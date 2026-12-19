export function generatePrintAgentScript(defaultServerUrl: string): string {
  return `#!/usr/bin/env node
/**
 * LocalBridge LAN — Workstation Print & Folder Bridge Agent
 * Zero-dependency Node.js bridge that shares USB / driver-installed printers
 * and selected local folders (read-only) on this PC with every device on your LAN.
 *
 * Usage:
 *   node localbridge-print-agent.mjs --server ${defaultServerUrl}
 *   node localbridge-print-agent.mjs --server ${defaultServerUrl} --token <PAIRING_TOKEN>
 *   node localbridge-print-agent.mjs --server ${defaultServerUrl} --share "D:\\Invoices" --share "Design=C:\\Users\\Me\\Designs"
 */

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const AGENT_PROTOCOL_VERSION = 2;

function parseArgs(argv) {
  const out = {
    server: ${JSON.stringify(defaultServerUrl)},
    fallbackUrls: [],
    token: '',
    name: os.hostname(),
    extraPrinters: [],
    shares: [],
    remoteBrowseEnabled: true,
  };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--server' && argv[i + 1]) out.server = argv[++i];
    else if (argv[i] === '--fallback' && argv[i + 1]) {
      for (const item of argv[++i].split(',')) {
        const clean = item.trim();
        if (clean) out.fallbackUrls.push(clean);
      }
    } else if (argv[i] === '--token' && argv[i + 1]) out.token = argv[++i];
    else if (argv[i] === '--name' && argv[i + 1]) out.name = argv[++i];
    else if (argv[i] === '--no-remote-browse') out.remoteBrowseEnabled = false;
    else if (argv[i] === '--printer' && argv[i + 1]) {
      const raw = argv[++i];
      for (const item of raw.split(',')) {
        const clean = item.trim();
        if (clean) out.extraPrinters.push(clean);
      }
    } else if (argv[i] === '--share' && argv[i + 1]) {
      const raw = argv[++i].trim();
      if (raw) out.shares.push(raw);
    }
  }
  return out;
}

const config = parseArgs(process.argv);
let candidateUrlIndex = 0;
let consecutiveFailCount = 0;

function getCandidateServerUrls() {
  const out = [];
  const seen = new Set();
  for (const raw of [config.server, ...(config.fallbackUrls || [])]) {
    try {
      const u = new URL(String(raw || '').trim());
      const origin = u.protocol + '//' + u.host;
      if (!seen.has(origin)) {
        seen.add(origin);
        out.push(origin);
      }
    } catch {
      // ignore invalid URL
    }
  }
  return out.length > 0 ? out : [config.server];
}

function refreshFallbackUrlsFromHost(origin) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL('/api/lan-urls', origin);
      const transport = parsed.protocol === 'https:' ? https : http;
      const headers = {};
      if (config.token) {
        headers['x-pairing-token'] = config.token;
        headers.Authorization = 'Bearer ' + config.token;
      }
      const req = transport.get(parsed, { headers, timeout: 4000, rejectUnauthorized: false }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            resolve();
            return;
          }
          try {
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (Array.isArray(payload && payload.fallbackUrls)) {
              config.fallbackUrls = payload.fallbackUrls.filter((u) => typeof u === 'string' && u !== config.server);
            }
          } catch {
            // ignore parse error
          }
          resolve();
        });
      });
      req.on('error', () => resolve());
      req.on('timeout', () => {
        req.destroy();
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

function expandUserPath(rawPath) {
  const trimmed = String(rawPath || '').trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function getSystemRoots() {
  if (process.platform === 'win32') {
    const drives = [];
    for (let code = 67; code <= 90; code++) {
      const root = String.fromCharCode(code) + ':\\\\';
      try {
        if (fs.existsSync(root)) drives.push(root);
      } catch {
        // skip inaccessible drive
      }
    }
    return drives.length > 0 ? drives : ['C:\\\\'];
  }
  return ['/'];
}

function parseShareSpec(spec) {
  const idx = spec.indexOf('=');
  if (idx > 0) {
    const left = spec.slice(0, idx).trim();
    const right = spec.slice(idx + 1).trim();
    if (left && right && !left.includes('/') && !left.includes('\\\\') && !left.includes(':')) {
      return { customLabel: left.slice(0, 80), rawPath: right };
    }
  }
  return { customLabel: '', rawPath: spec };
}

function discoverCliShares() {
  const hostName = config.name || os.hostname();
  const list = [];
  const seenPaths = new Set();

  for (const rawSpec of config.shares) {
    const { customLabel, rawPath } = parseShareSpec(rawSpec);
    try {
      const expanded = expandUserPath(rawPath);
      const resolved = path.resolve(expanded);
      const stat = fs.statSync(resolved);
      if (!stat.isDirectory()) {
        console.warn('Skipping --share (not a directory):', rawPath);
        continue;
      }
      const canonical = fs.realpathSync(resolved);
      const normKey = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
      if (seenPaths.has(normKey)) continue;
      seenPaths.add(normKey);

      const idHash = crypto
        .createHash('sha1')
        .update(hostName.toLowerCase() + '|' + normKey)
        .digest('hex')
        .slice(0, 16);
      const label = customLabel || path.basename(canonical) || canonical;
      list.push({
        id: 'agent-share:' + idHash,
        label,
        rootPath: canonical,
        addedByDevice: hostName,
        createdAt: new Date().toISOString(),
        exists: true,
        sourceKind: 'remote-agent',
        machineName: hostName,
        managedByAgent: true,
      });
    } catch (err) {
      console.warn('Skipping --share (' + rawPath + '):', err?.message || err);
    }
  }
  return list;
}

const MIME_MAP = {
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  yaml: 'text/yaml; charset=utf-8',
  yml: 'text/yaml; charset=utf-8',
  ini: 'text/plain; charset=utf-8',
  conf: 'text/plain; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  '7z': 'application/x-7z-compressed',
  rar: 'application/vnd.rar',
  iso: 'application/x-iso9660-image',
};

function guessMimeType(filename) {
  const ext = path.extname(filename).replace(/^\\./, '').toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

function classifyFile(filename, mimeType) {
  const ext = path.extname(filename).replace(/^\\./, '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();
  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tiff', 'ico', 'heic'].includes(ext)) {
    return { extension: ext || 'img', category: 'image' };
  }
  if (mime === 'application/pdf' || mime.startsWith('text/') || ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'csv', 'txt', 'md', 'rtf', 'json', 'xml', 'yaml', 'yml', 'log'].includes(ext)) {
    return { extension: ext || 'doc', category: 'document' };
  }
  if (['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'bz2', 'xz', 'iso'].includes(ext)) {
    return { extension: ext || 'zip', category: 'archive' };
  }
  if (mime.startsWith('audio/') || mime.startsWith('video/') || ['mp3', 'wav', 'flac', 'aac', 'ogg', 'mp4', 'mkv', 'mov', 'avi', 'webm'].includes(ext)) {
    return { extension: ext || 'media', category: 'media' };
  }
  if (['exe', 'msi', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'apk', 'sh', 'bat', 'ps1'].includes(ext)) {
    return { extension: ext || 'bin', category: 'executable' };
  }
  return { extension: ext || 'bin', category: 'other' };
}

function normalizeRelativePath(rawRel) {
  if (!rawRel) return '';
  if (rawRel.includes('\\0')) {
    throw new Error('Invalid path.');
  }
  const normalizedSlashes = rawRel.replace(/\\\\/g, '/').trim();
  if (!normalizedSlashes || normalizedSlashes === '/') return '';
  if (path.isAbsolute(rawRel) || /^[a-zA-Z]:/.test(normalizedSlashes)) {
    throw new Error('Absolute paths are not permitted inside shared folders.');
  }
  const segments = normalizedSlashes.split('/').filter((s) => s.length > 0 && s !== '.');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error('Directory traversal is not permitted.');
    }
  }
  return segments.join('/');
}

async function browseLocalFilesystem(requestedPath) {
  if (!config.remoteBrowseEnabled) {
    throw new Error('Remote filesystem browsing is disabled on this Share PC (--no-remote-browse).');
  }
  const homePath = os.homedir();
  const roots = getSystemRoots();
  let target = requestedPath && requestedPath.trim() ? expandUserPath(requestedPath) : homePath;
  if (target.includes('\\0')) throw new Error('Invalid folder path.');
  target = path.resolve(target);
  const stat = await fs.promises.stat(target).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error('Folder does not exist on this workstation: ' + target);
  }
  const canonical = await fs.promises.realpath(target).catch(() => target);
  const parsedRoot = path.parse(canonical).root;
  const parent = canonical === parsedRoot ? null : path.dirname(canonical);

  const entries = await fs.promises.readdir(canonical, { withFileTypes: true });
  const directories = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(canonical, entry.name);
    let isDir = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        isDir = (await fs.promises.stat(full)).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (isDir) directories.push({ name: entry.name, fullPath: full });
  }
  directories.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  return {
    currentPath: canonical,
    parentPath: parent,
    homePath,
    roots,
    directories: directories.slice(0, 400),
  };
}

function assertShareAllowed(rootPath) {
  if (config.remoteBrowseEnabled) return;
  const targetReal = fs.realpathSync(path.resolve(rootPath));
  const allowed = discoverCliShares().some((s) => s.rootPath === targetReal);
  if (!allowed) {
    throw new Error('Remote access to unconfigured folder is disabled by --no-remote-browse.');
  }
}

async function resolveLocalShareTarget(rootPath, rawRelPath, expectedType) {
  assertShareAllowed(rootPath);
  const cleanRelativePath = normalizeRelativePath(rawRelPath);
  const rootStat = await fs.promises.stat(rootPath).catch(() => null);
  if (!rootStat || !rootStat.isDirectory()) {
    throw new Error('Shared folder is currently unavailable on ' + (config.name || os.hostname()) + '.');
  }
  const rootReal = await fs.promises.realpath(rootPath);
  const segments = cleanRelativePath ? cleanRelativePath.split('/') : [];
  const candidate = path.resolve(rootReal, ...segments);
  const boundaryPrefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
  if (candidate !== rootReal && !candidate.startsWith(boundaryPrefix)) {
    throw new Error('Path escapes shared folder boundary.');
  }
  const realTarget = await fs.promises.realpath(candidate).catch(() => {
    throw new Error('Requested file or folder was not found.');
  });
  if (realTarget !== rootReal && !realTarget.startsWith(boundaryPrefix)) {
    throw new Error('Symlink target escapes shared folder boundary.');
  }
  const targetStat = await fs.promises.stat(realTarget);
  if (expectedType === 'dir' && !targetStat.isDirectory()) {
    throw new Error('Requested path is not a folder.');
  }
  if (expectedType === 'file' && !targetStat.isFile()) {
    throw new Error('Requested path is not a file.');
  }
  return { rootReal, targetReal: realTarget, cleanRelativePath, stat: targetStat };
}

async function listLocalShareContents(shareMeta, rawRelPath) {
  const { rootReal, targetReal, cleanRelativePath } = await resolveLocalShareTarget(
    shareMeta.rootPath,
    rawRelPath,
    'dir'
  );
  const entries = await fs.promises.readdir(targetReal, { withFileTypes: true });
  const folders = [];
  const files = [];
  const boundaryPrefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;

  for (const entry of entries) {
    const entryFull = path.join(targetReal, entry.name);
    let realEntry;
    let st;
    try {
      realEntry = await fs.promises.realpath(entryFull);
      if (realEntry !== rootReal && !realEntry.startsWith(boundaryPrefix)) {
        continue;
      }
      st = await fs.promises.stat(realEntry);
    } catch {
      continue;
    }
    const childRel = cleanRelativePath ? cleanRelativePath + '/' + entry.name : entry.name;
    if (st.isDirectory()) {
      folders.push({
        name: entry.name,
        relativePath: childRel,
        modifiedAt: st.mtime.toISOString(),
      });
    } else if (st.isFile()) {
      const mimeType = guessMimeType(entry.name);
      const cls = classifyFile(entry.name, mimeType);
      files.push({
        shareId: shareMeta.id,
        name: entry.name,
        relativePath: childRel,
        mimeType,
        extension: cls.extension,
        category: cls.category,
        sizeBytes: st.size,
        modifiedAt: st.mtime.toISOString(),
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const breadcrumbs = [{ label: shareMeta.label, relativePath: '' }];
  if (cleanRelativePath) {
    let acc = '';
    for (const part of cleanRelativePath.split('/')) {
      acc = acc ? acc + '/' + part : part;
      breadcrumbs.push({ label: part, relativePath: acc });
    }
  }

  return {
    share: { ...shareMeta, exists: true },
    currentPath: cleanRelativePath,
    breadcrumbs,
    folders,
    files,
  };
}

function streamFileToRelay(filePath, fileSize, relayUrl) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(relayUrl);
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.request(
      parsed,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(fileSize),
        },
        timeout: 12_000,
      },
      (res) => {
        res.resume();
        if ((res.statusCode || 500) >= 400) {
          reject(new Error('Relay upload failed with HTTP ' + res.statusCode));
          return;
        }
        resolve();
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Relay HTTP upload timed out'));
    });
    req.on('error', reject);
    const stream = fs.createReadStream(filePath);
    stream.on('error', (err) => {
      req.destroy(err);
      reject(err);
    });
    stream.pipe(req);
  });
}

async function streamFileViaWsChunks(filePath, fileSize, requestId, sendJson) {
  const MAX_WS_FALLBACK_BYTES = 64 * 1024 * 1024;
  if (fileSize > MAX_WS_FALLBACK_BYTES) {
    throw new Error('File exceeds 64 MB WebSocket fallback limit while HTTP relay is blocked.');
  }
  const CHUNK_SIZE = 192 * 1024;
  const handle = await fs.promises.open(filePath, 'r');
  try {
    let offset = 0;
    let seq = 0;
    const buf = Buffer.allocUnsafe(CHUNK_SIZE);
    while (offset < fileSize) {
      const { bytesRead } = await handle.read(buf, 0, Math.min(CHUNK_SIZE, fileSize - offset), offset);
      if (bytesRead <= 0) break;
      sendJson({
        type: 'bridge:share_fetch_chunk',
        requestId,
        seq,
        totalBytes: fileSize,
        dataB64: buf.subarray(0, bytesRead).toString('base64'),
      });
      seq += 1;
      offset += bytesRead;
      if (seq % 8 === 0) {
        await new Promise((r) => setTimeout(r, 4));
      }
    }
    sendJson({
      type: 'bridge:share_fetch_end',
      requestId,
      totalBytes: fileSize,
    });
  } finally {
    await handle.close();
  }
}

const WINDOWS_DISCOVER_PS = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '$ErrorActionPreference = "SilentlyContinue"',
  '$map = @{}',
  'function Add-Entry($name, $driver, $port, $offline, $busy, $isDef) {',
  '  if ([string]::IsNullOrWhiteSpace($name)) { return }',
  '  $clean = $name.Trim()',
  '  $key = $clean.ToLowerInvariant()',
  '  if (-not $map.ContainsKey($key)) {',
  '    $map[$key] = [PSCustomObject]@{',
  '      Name = $clean',
  '      DriverName = if ($driver) { [string]$driver } else { "" }',
  '      PortName = if ($port) { [string]$port } else { "" }',
  '      Offline = [bool]$offline',
  '      Busy = [bool]$busy',
  '      Default = [bool]$isDef',
  '    }',
  '  } else {',
  '    $e = $map[$key]',
  '    if (-not $e.DriverName -and $driver) { $e.DriverName = [string]$driver }',
  '    if (-not $e.PortName -and $port) { $e.PortName = [string]$port }',
  '    if ($isDef) { $e.Default = $true }',
  '  }',
  '}',
  'try {',
  '  $wmi = Get-CimInstance -ClassName Win32_Printer',
  '  if (-not $wmi) { $wmi = Get-WmiObject -Class Win32_Printer }',
  '  foreach ($p in $wmi) {',
  '    $isOff = [bool]$p.WorkOffline -or ($p.PrinterStatus -eq 7) -or (($p.PrinterState -band 128) -ne 0)',
  '    $isBusy = ($p.PrinterStatus -eq 4) -or ($p.PrinterStatus -eq 5)',
  '    Add-Entry $p.Name $p.DriverName $p.PortName $isOff $isBusy $p.Default',
  '  }',
  '} catch {}',
  'try {',
  '  Import-Module PrintManagement -ErrorAction SilentlyContinue',
  '  foreach ($p in (Get-Printer)) {',
  '    $st = ([string]$p.PrinterStatus).ToLowerInvariant()',
  '    $isOff = ($st -eq "offline") -or ($p.PrinterStatus -eq 7)',
  '    $isBusy = ($st -eq "printing") -or ($p.PrinterStatus -eq 4)',
  '    Add-Entry $p.Name $p.DriverName $p.PortName $isOff $isBusy $p.Default',
  '  }',
  '} catch {}',
  'try {',
  '  Add-Type -AssemblyName System.Printing',
  '  $ps = New-Object System.Printing.LocalPrintServer',
  '  $defQueue = ""',
  '  try { $defQueue = $ps.DefaultPrintQueue.Name } catch {}',
  '  foreach ($q in $ps.GetPrintQueues(@("Local", "Connections"))) {',
  '    Add-Entry $q.Name $q.QueueDriver.Name $q.QueuePort.Name $q.IsOffline $q.IsBusy ($q.Name -eq $defQueue)',
  '  }',
  '} catch {}',
  'try {',
  '  Add-Type -AssemblyName System.Drawing',
  '  $defName = ""',
  '  try { $defName = (New-Object System.Drawing.Printing.PrinterSettings).PrinterName } catch {}',
  '  foreach ($n in [System.Drawing.Printing.PrinterSettings]::InstalledPrinters) {',
  '    Add-Entry $n "Windows Driver" "" $false $false ($n -eq $defName)',
  '  }',
  '} catch {}',
  'try {',
  '  Get-ChildItem "HKLM:\\\\SYSTEM\\\\CurrentControlSet\\\\Control\\\\Print\\\\Printers" | ForEach-Object {',
  '    $props = Get-ItemProperty $_.PSPath',
  '    $pName = if ($props.Name) { $props.Name } else { $_.PSChildName }',
  '    Add-Entry $pName $props."Printer Driver" $props.Port $false $false $false',
  '  }',
  '} catch {}',
  'try {',
  '  Get-ChildItem "HKCU:\\\\Printers\\\\Connections" | ForEach-Object {',
  '    $unc = $_.PSChildName -replace ",", "\\\\\\\\"',
  '    Add-Entry $unc "Windows Network Driver" "Registry" $false $false $false',
  '  }',
  '} catch {}',
  '$list = @($map.Values)',
  'if ($list.Count -eq 0) { "[]" } else { ConvertTo-Json -InputObject $list -Compress }',
].join('\\n');

function mergeExtraPrinters(list, hostName) {
  const seen = new Set(list.map((p) => p.osDriverName.toLowerCase()));
  for (const extra of config.extraPrinters) {
    if (!seen.has(extra.toLowerCase())) {
      seen.add(extra.toLowerCase());
      list.push({
        name: extra,
        osDriverName: extra,
        driverDetail: 'Manual Driver Binding (--printer)',
        hostMachineName: hostName,
        status: 'ready',
        isDefault: false,
      });
    }
  }
  return list;
}

async function discoverLocalDriverPrinters() {
  const hostName = config.name || os.hostname();
  if (process.platform === 'win32') {
    try {
      const encoded = Buffer.from(WINDOWS_DISCOVER_PS, 'utf16le').toString('base64');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }
      );
      const raw = stdout.trim();
      if (!raw) return mergeExtraPrinters([], hostName);
      const parsed = JSON.parse(raw);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const detected = rows
        .filter((r) => r && r.Name)
        .map((r) => ({
          name: String(r.Name).trim(),
          osDriverName: String(r.Name).trim(),
          driverDetail: [r.DriverName, r.PortName].filter(Boolean).join(' · ') || 'Windows Driver',
          hostMachineName: hostName,
          status: r.Offline ? 'offline' : r.Busy ? 'busy' : 'ready',
          isDefault: Boolean(r.Default),
        }));
      return mergeExtraPrinters(detected, hostName);
    } catch (err) {
      console.error('Windows printer scan warning:', err?.message || err);
      return mergeExtraPrinters([], hostName);
    }
  }

  try {
    const { stdout } = await execFileAsync('lpstat', ['-p', '-d'], { timeout: 5000 });
    const lines = stdout.split(/\\r?\\n/);
    let defName = '';
    const list = [];
    for (const line of lines) {
      const d = line.match(/^system default destination:\\s*(.+)$/i);
      if (d) { defName = d[1].trim(); continue; }
      const m = line.match(/^printer\\s+(\\S+)\\s+(.+)$/i);
      if (m) {
        const name = m[1].trim();
        const detail = m[2].trim();
        list.push({
          name,
          osDriverName: name,
          driverDetail: 'CUPS · ' + detail,
          hostMachineName: hostName,
          status: /disabled|offline/i.test(detail) ? 'offline' : /printing|processing/i.test(detail) ? 'busy' : 'ready',
          isDefault: false,
        });
      }
    }
    for (const p of list) {
      if (defName && p.osDriverName === defName) p.isDefault = true;
    }
    return mergeExtraPrinters(list, hostName);
  } catch {
    return mergeExtraPrinters([], hostName);
  }
}

async function printLocalFile(filePath, job) {
  const driverName = job.osDriverName;
  const copies = Math.max(1, Math.min(99, Number(job.copies) || 1));

  if (process.platform === 'win32') {
    const psScript = [
      '$ErrorActionPreference = "Stop"',
      '$file = $env:LB_PRINT_FILE',
      '$printer = $env:LB_PRINT_PRINTER',
      '$copies = [int]$env:LB_PRINT_COPIES',
      '$landscape = ($env:LB_PRINT_ORIENTATION -eq "landscape")',
      '$ext = [System.IO.Path]::GetExtension($file).ToLowerInvariant()',
      'function Invoke-WinPrint($f, $p) {',
      '  if ($ext -in @(".txt", ".log", ".csv", ".md", ".json", ".xml")) {',
      '    Get-Content -Raw -Path $f | Out-Printer -Name $p',
      '    return',
      '  }',
      '  if ($ext -in @(".png", ".jpg", ".jpeg", ".bmp", ".gif")) {',
      '    Add-Type -AssemblyName System.Drawing',
      '    $img = [System.Drawing.Image]::FromFile($f)',
      '    $doc = New-Object System.Drawing.Printing.PrintDocument',
      '    $doc.PrinterSettings.PrinterName = $p',
      '    $doc.DefaultPageSettings.Landscape = $landscape',
      '    $doc.add_PrintPage({ param($s, $e)',
      '      $bounds = $e.MarginBounds',
      '      $ratio = [Math]::Min($bounds.Width / $img.Width, $bounds.Height / $img.Height)',
      '      $w = [int]($img.Width * $ratio)',
      '      $h = [int]($img.Height * $ratio)',
      '      $e.Graphics.DrawImage($img, $bounds.Left, $bounds.Top, $w, $h)',
      '      $e.HasMorePages = $false',
      '    })',
      '    try { $doc.Print() } finally { $img.Dispose(); $doc.Dispose() }',
      '    return',
      '  }',
      '  try {',
      '    $psi = New-Object System.Diagnostics.ProcessStartInfo',
      '    $psi.FileName = $f',
      '    $psi.Verb = "PrintTo"',
      '    $psi.Arguments = "\\"" + $p + "\\""',
      '    $psi.UseShellExecute = $true',
      '    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden',
      '    $proc = [System.Diagnostics.Process]::Start($psi)',
      '    if ($proc) { $proc.WaitForExit(20000) | Out-Null }',
      '    return',
      '  } catch {',
      '    if ($ext -eq ".pdf") {',
      '      $pf86 = [Environment]::GetEnvironmentVariable("ProgramFiles(x86)")',
      '      $sumatra = @("$env:LOCALAPPDATA\\\\SumatraPDF\\\\SumatraPDF.exe", "$env:ProgramFiles\\\\SumatraPDF\\\\SumatraPDF.exe", "$pf86\\\\SumatraPDF\\\\SumatraPDF.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1',
      '      if ($sumatra) { Start-Process -FilePath $sumatra -ArgumentList @("-print-to", $p, "-silent", $f) -WindowStyle Hidden -Wait; return }',
      '      $acro = @("$env:ProgramFiles\\\\Adobe\\\\Acrobat DC\\\\Acrobat\\\\Acrobat.exe", "$pf86\\\\Adobe\\\\Acrobat Reader DC\\\\Reader\\\\AcroRd32.exe", "$env:ProgramFiles\\\\Adobe\\\\Acrobat Reader DC\\\\Reader\\\\AcroRd32.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1',
      '      if ($acro) { Start-Process -FilePath $acro -ArgumentList @("/t", $f, $p) -WindowStyle Hidden; Start-Sleep -Seconds 4; return }',
      '    }',
      '    throw "No Windows PrintTo handler found for $ext files on this PC. Install SumatraPDF or Adobe Reader to spool PDFs from LAN apps."',
      '  }',
      '}',
      'for ($i = 0; $i -lt $copies; $i++) { Invoke-WinPrint $file $printer }',
    ].join('\\n');
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        timeout: 45_000,
        env: {
          ...process.env,
          LB_PRINT_FILE: filePath,
          LB_PRINT_PRINTER: driverName,
          LB_PRINT_COPIES: String(copies),
          LB_PRINT_ORIENTATION: job.orientation === 'landscape' ? 'landscape' : 'portrait',
        },
      }
    );
    return 'Spooled via Windows driver "' + driverName + '".';
  }

  const args = ['-d', driverName, '-n', String(copies)];
  if (job.orientation === 'landscape') args.push('-o', 'landscape');
  if (job.duplex === 'long-edge') args.push('-o', 'sides=two-sided-long-edge');
  else if (job.duplex === 'short-edge') args.push('-o', 'sides=two-sided-short-edge');
  args.push('--', filePath);
  const { stdout } = await execFileAsync('lp', args, { timeout: 20_000 });
  return stdout.trim() || 'Spooled via CUPS driver "' + driverName + '".';
}

function downloadFileToTemp(urlString, fileName) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const transport = parsed.protocol === 'https:' ? https : http;
    const safeName = path.basename(fileName || 'job.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
    const tempPath = path.join(os.tmpdir(), 'lb-print-' + crypto.randomUUID() + '-' + safeName);

    const req = transport.get(
      parsed,
      { headers: config.token ? { Authorization: 'Bearer ' + config.token } : {} },
      (res) => {
        if ((res.statusCode || 500) >= 400) {
          reject(new Error('HTTP ' + res.statusCode + ' downloading print file.'));
          return;
        }
        const out = fs.createWriteStream(tempPath);
        res.pipe(out);
        out.on('finish', () => out.close(() => resolve(tempPath)));
        out.on('error', reject);
      }
    );
    req.on('error', reject);
  });
}

// Strict RFC 6455 WebSocket frame builder (every client->server frame MUST be masked)
function createWsFrame(opcode, data) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data || ''), 'utf8');
  const mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | payload.length;
    mask.copy(header, 2);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(8);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.alloc(14);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
    mask.copy(header, 10);
  }
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    masked[i] = payload[i] ^ mask[i % 4];
  }
  return Buffer.concat([header, masked]);
}

function connectAgent() {
  let reconnectScheduled = false;
  let printerTimer = null;
  let pingTimer = null;
  const candidates = getCandidateServerUrls();
  const activeOrigin = candidates[candidateUrlIndex % candidates.length] || config.server;
  const cleanupAndRetry = () => {
    if (printerTimer) {
      clearInterval(printerTimer);
      printerTimer = null;
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (reconnectScheduled) return;
    reconnectScheduled = true;
    consecutiveFailCount += 1;
    const nextCandidates = getCandidateServerUrls();
    if (nextCandidates.length > 1 && consecutiveFailCount >= 2) {
      candidateUrlIndex = (candidateUrlIndex + 1) % nextCandidates.length;
      consecutiveFailCount = 0;
      console.log('Switching to fallback host URL:', nextCandidates[candidateUrlIndex]);
    } else {
      console.log('Host unavailable or disconnected. Reconnecting in 3s...');
    }
    setTimeout(connectAgent, 3000);
  };

  let baseUrl;
  let isTls = false;
  let port = 80;
  let socket;
  try {
    baseUrl = new URL(activeOrigin);
    isTls = baseUrl.protocol === 'https:';
    port = Number(baseUrl.port) || (isTls ? 443 : 80);
    socket = isTls
      ? tls.connect({ host: baseUrl.hostname, port, servername: baseUrl.hostname })
      : net.createConnection({ host: baseUrl.hostname, port });
  } catch (err) {
    console.error('Connection setup error:', err?.message || err);
    cleanupAndRetry();
    return;
  }

  const wsKey = crypto.randomBytes(16).toString('base64');
  let handshakeDone = false;
  let rxBuffer = Buffer.alloc(0);
  let lastPrinterSignature = '';
  let lastShareSignature = '';

  const safeWriteFrame = (opcode, data) => {
    if (!socket.destroyed && socket.writable) {
      try {
        socket.write(createWsFrame(opcode, data));
      } catch {
        // socket closing
      }
    }
  };

  const sendJson = (obj) => {
    safeWriteFrame(0x01, JSON.stringify(obj));
  };

  const logPrinters = (list) => {
    const sig = list.map((p) => p.name + ':' + p.status).join('|');
    if (sig !== lastPrinterSignature) {
      lastPrinterSignature = sig;
      console.log('Sharing', list.length, 'local driver printer(s):');
      for (const p of list) {
        console.log('  -', p.name, '[' + p.status + ']', '(' + p.driverDetail + ')');
      }
    }
  };

  const logShares = (list) => {
    const sig = list.map((s) => s.id + ':' + s.rootPath + ':' + s.exists).join('|');
    if (sig !== lastShareSignature) {
      lastShareSignature = sig;
      if (list.length > 0) {
        console.log('Sharing', list.length, 'read-only folder(s):');
        for (const s of list) {
          console.log('  -', s.label, '->', s.rootPath);
        }
      }
    }
  };

  socket.setTimeout(10_000);
  socket.on('timeout', () => {
    if (!handshakeDone) {
      console.error('Connection timed out reaching', config.server);
      console.error('Tip: On Linux host, allow port 3000 with: sudo ufw allow 3000/tcp');
      socket.destroy();
    }
  });

  const onConnectEvent = isTls ? 'secureConnect' : 'connect';
  socket.on(onConnectEvent, () => {
    socket.setTimeout(0);
    const req = [
      'GET /ws HTTP/1.1',
      'Host: ' + baseUrl.host,
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Key: ' + wsKey,
      'Sec-WebSocket-Version: 13',
      '',
      '',
    ].join('\\r\\n');
    socket.write(req);
  });

  socket.on('data', async (chunk) => {
    rxBuffer = Buffer.concat([rxBuffer, chunk]);
    if (!handshakeDone) {
      const idx = rxBuffer.indexOf('\\r\\n\\r\\n');
      if (idx === -1) return;
      const head = rxBuffer.subarray(0, idx).toString('utf8');
      rxBuffer = rxBuffer.subarray(idx + 4);
      if (!head.includes('101')) {
        console.error('WebSocket upgrade failed:', head.split('\\r\\n')[0]);
        socket.destroy();
        return;
      }
      handshakeDone = true;
      consecutiveFailCount = 0;
      void refreshFallbackUrlsFromHost(activeOrigin);
      const printers = await discoverLocalDriverPrinters();
      const shares = discoverCliShares();
      console.log('Connected to', activeOrigin);
      logPrinters(printers);
      logShares(shares);

      sendJson({
        type: 'bridge:hello',
        protocolVersion: AGENT_PROTOCOL_VERSION,
        deviceName: config.name,
        osLabel: os.platform() + ' (' + os.arch() + ')',
        token: config.token || undefined,
        printers,
        shares,
        remoteBrowseEnabled: config.remoteBrowseEnabled,
      });

      printerTimer = setInterval(async () => {
        const updated = await discoverLocalDriverPrinters();
        logPrinters(updated);
        sendJson({ type: 'bridge:printers', printers: updated });

        const updatedShares = discoverCliShares();
        const nextShareSig = updatedShares.map((s) => s.id + ':' + s.rootPath + ':' + s.exists).join('|');
        if (nextShareSig !== lastShareSignature) {
          logShares(updatedShares);
          sendJson({
            type: 'bridge:shares',
            shares: updatedShares,
            remoteBrowseEnabled: config.remoteBrowseEnabled,
          });
        }
      }, 15_000);

      pingTimer = setInterval(() => {
        sendJson({ type: 'ping', ts: Date.now() });
      }, 12_000);
    }

    while (rxBuffer.length >= 2) {
      const opcode = rxBuffer[0] & 0x0f;
      const masked = (rxBuffer[1] & 0x80) !== 0;
      let len = rxBuffer[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (rxBuffer.length < 4) break;
        len = rxBuffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (rxBuffer.length < 10) break;
        len = Number(rxBuffer.readBigUInt64BE(2));
        offset = 10;
      }
      const total = offset + (masked ? 4 : 0) + len;
      if (rxBuffer.length < total) break;

      let payload = rxBuffer.subarray(offset + (masked ? 4 : 0), total);
      if (masked) {
        const maskKey = rxBuffer.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(payload.length);
        for (let i = 0; i < payload.length; i++) {
          unmasked[i] = payload[i] ^ maskKey[i % 4];
        }
        payload = unmasked;
      }
      rxBuffer = rxBuffer.subarray(total);

      if (opcode === 0x08) {
        safeWriteFrame(0x08, payload.subarray(0, 2));
        socket.end();
        break;
      }
      if (opcode === 0x09) {
        safeWriteFrame(0x0a, payload);
        continue;
      }
      if (opcode === 0x0a) {
        continue;
      }
      if (opcode === 0x01) {
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.type === 'bridge:print_job') {
            console.log('Receiving print job:', msg.fileName, '->', msg.osDriverName);
            sendJson({
              type: 'bridge:job_status',
              jobId: msg.jobId,
              status: 'spooling',
              detail: 'Downloading file from LAN hub...',
            });
            let tempFile = '';
            try {
              const targetUrl = new URL(msg.downloadPath, activeOrigin).toString();
              tempFile = await downloadFileToTemp(targetUrl, msg.fileName);
              const detail = await printLocalFile(tempFile, msg);
              console.log('Printed:', msg.fileName);
              sendJson({
                type: 'bridge:job_status',
                jobId: msg.jobId,
                status: 'completed',
                detail,
              });
            } catch (err) {
              console.error('Print error:', err.message);
              sendJson({
                type: 'bridge:job_status',
                jobId: msg.jobId,
                status: 'failed',
                detail: err.message,
              });
            } finally {
              if (tempFile) fs.promises.unlink(tempFile).catch(() => {});
            }
          } else if (msg.type === 'bridge:fs_browse') {
            try {
              const data = await browseLocalFilesystem(msg.path);
              sendJson({
                type: 'bridge:fs_browse_result',
                requestId: msg.requestId,
                ok: true,
                data,
              });
            } catch (err) {
              sendJson({
                type: 'bridge:fs_browse_result',
                requestId: msg.requestId,
                ok: false,
                error: err?.message || 'Unable to inspect workstation folder.',
              });
            }
          } else if (msg.type === 'bridge:share_browse') {
            try {
              const data = await listLocalShareContents(
                {
                  id: msg.shareId,
                  label: msg.label || path.basename(msg.rootPath || '') || 'Shared Folder',
                  rootPath: msg.rootPath,
                  addedByDevice: config.name,
                  createdAt: msg.createdAt || new Date().toISOString(),
                  sourceKind: 'remote-agent',
                  machineName: config.name,
                },
                msg.relativePath || ''
              );
              sendJson({
                type: 'bridge:share_browse_result',
                requestId: msg.requestId,
                ok: true,
                data,
              });
            } catch (err) {
              sendJson({
                type: 'bridge:share_browse_result',
                requestId: msg.requestId,
                ok: false,
                error: err?.message || 'Unable to browse shared folder.',
              });
            }
          } else if (msg.type === 'bridge:share_fetch_file') {
            (async () => {
              try {
                const resolved = await resolveLocalShareTarget(
                  msg.rootPath,
                  msg.relativePath || '',
                  'file'
                );
                const relayUrl = new URL(msg.relayPath, activeOrigin).toString();
                try {
                  await streamFileToRelay(resolved.targetReal, resolved.stat.size, relayUrl);
                } catch (relayErr) {
                  if (msg.wsFallback !== false) {
                    await streamFileViaWsChunks(
                      resolved.targetReal,
                      resolved.stat.size,
                      msg.requestId,
                      sendJson
                    );
                  } else {
                    throw relayErr;
                  }
                }
              } catch (err) {
                sendJson({
                  type: 'bridge:share_fetch_error',
                  requestId: msg.requestId,
                  error: err?.message || 'Failed to read shared file.',
                });
              }
            })();
          } else if (msg.type === 'error') {
            console.error('Server error:', msg.message);
            if (/token/i.test(msg.message || '')) {
              console.error('Tip: Click "Generate Pairing Token" in Printers & Queue and pass --token <TOKEN>.');
            }
          }
        } catch {
          // ignore malformed JSON
        }
      }
    }
  });

  socket.on('close', cleanupAndRetry);
  socket.on('error', (err) => {
    console.error('Socket error:', err.message);
    if (err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' || err.code === 'EHOSTUNREACH') {
      console.error('Tip: Make sure the host server is running and port 3000 is allowed (sudo ufw allow 3000/tcp).');
    }
    cleanupAndRetry();
  });
}

console.log('Starting LocalBridge LAN Print & Folder Agent for', config.name, '->', config.server);
connectAgent();
`;
}

export function generateWindowsAgentSetupScript(opts: {
  serverUrl: string;
  pairingToken?: string;
  extraShares?: string[];
}): string {
  const cleanServerUrl = (opts.serverUrl || 'http://192.168.1.250:3000')
    .replace(/["'`$&;|<>%\r\n]/g, '')
    .trim();
  const cleanToken = (opts.pairingToken || '')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .trim();
  const extraShareFlags = (opts.extraShares || [])
    .map((s) => s.replace(/["%&\r\n]/g, '').trim())
    .filter(Boolean)
    .map((s) => `--share "${s}"`)
    .join(' ');

  const tokenArg = cleanToken ? ` --token ${cleanToken}` : '';
  const shareArg = extraShareFlags ? ` ${extraShareFlags}` : '';
  const curlAuthArg = cleanToken ? `-H "Authorization: Bearer ${cleanToken}" ` : '';
  const psAuthHeader = cleanToken
    ? `$headers = @{ Authorization = 'Bearer ${cleanToken}' }; `
    : '$headers = @{}; ';

  const lines: string[] = [
    '@echo off',
    'setlocal enabledelayedexpansion',
    'title DragonGroup LocalBridge - Windows Print Agent Auto-Setup',
    'color 0A',
    '',
    'echo ============================================================',
    'echo   DRAGONGROUP LOCALBRIDGE - WINDOWS PRINT AGENT SETUP',
    `echo   Host Server: ${cleanServerUrl}`,
    'echo ============================================================',
    'echo.',
    '',
    'set "AGENT_DIR=%LOCALAPPDATA%\\DragonGroup\\LocalBridgeAgent"',
    'if not exist "%AGENT_DIR%" mkdir "%AGENT_DIR%" >nul 2>&1',
    `set "HOST_URL=${cleanServerUrl}"`,
    '',
    'echo [1/6] Checking Node.js installation...',
    'set "NODE_EXE="',
    'for /f "delims=" %%N in (\'where node 2^>nul\') do if not defined NODE_EXE set "NODE_EXE=%%N"',
    'if not defined NODE_EXE if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE_EXE=%ProgramFiles%\\nodejs\\node.exe"',
    'if not defined NODE_EXE if exist "%ProgramFiles(x86)%\\nodejs\\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\\nodejs\\node.exe"',
    'if not defined NODE_EXE if exist "%LOCALAPPDATA%\\Programs\\nodejs\\node.exe" set "NODE_EXE=%LOCALAPPDATA%\\Programs\\nodejs\\node.exe"',
    '',
    'if not defined NODE_EXE (',
    '    echo Node.js not found. Installing Node.js LTS via built-in Windows installer (no winget required)...',
    '    echo [2/6] Downloading official Node.js LTS MSI package...',
    '    set "NODE_MSI=%TEMP%\\nodejs-lts-localbridge.msi"',
    '    powershell -NoProfile -ExecutionPolicy Bypass -Command ^',
    '      "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; ' +
      "$arch = if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }; " +
      "$index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 20; " +
      '$lts = $index | Where-Object { $_.lts } | Select-Object -First 1; ' +
      'if (-not $lts) { throw \'Could not resolve Node.js LTS version.\' }; ' +
      "$ver = $lts.version; " +
      "$url = 'https://nodejs.org/dist/' + $ver + '/node-' + $ver + '-' + $arch + '.msi'; " +
      'Write-Host (\'Downloading \' + $url); ' +
      'if (Get-Command curl.exe -ErrorAction SilentlyContinue) { & curl.exe -fL --retry 2 $url -o $env:NODE_MSI } ' +
      'if (-not (Test-Path $env:NODE_MSI) -or ((Get-Item $env:NODE_MSI).Length -lt 1000000)) { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $env:NODE_MSI }"',
    '    if errorlevel 1 (',
    '        echo.',
    '        echo ERROR: Could not download Node.js automatically. Check internet access on first setup or install from https://nodejs.org/',
    '        pause',
    '        exit /b 1',
    '    )',
    '    echo Installing Node.js LTS silently via msiexec...',
    '    msiexec.exe /i "%NODE_MSI%" /qn /norestart',
    '    if errorlevel 1 (',
    '        echo Trying interactive progress Node.js install (UAC prompt may appear)...',
    '        msiexec.exe /i "%NODE_MSI%" /passive /norestart',
    '    )',
    '    del /f /q "%NODE_MSI%" >nul 2>&1',
    ') else (',
    '    echo [2/6] Node.js already installed: "%NODE_EXE%"',
    ')',
    '',
    'echo.',
    'echo [3/6] Refreshing Node.js path...',
    'set "PATH=%PATH%;%ProgramFiles%\\nodejs;%ProgramFiles(x86)%\\nodejs;%LOCALAPPDATA%\\Programs\\nodejs"',
    'set "NODE_EXE="',
    'for /f "delims=" %%N in (\'where node 2^>nul\') do if not defined NODE_EXE set "NODE_EXE=%%N"',
    'if not defined NODE_EXE if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE_EXE=%ProgramFiles%\\nodejs\\node.exe"',
    'if not defined NODE_EXE if exist "%ProgramFiles(x86)%\\nodejs\\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\\nodejs\\node.exe"',
    'if not defined NODE_EXE if exist "%LOCALAPPDATA%\\Programs\\nodejs\\node.exe" set "NODE_EXE=%LOCALAPPDATA%\\Programs\\nodejs\\node.exe"',
    'if not defined NODE_EXE (',
    '    echo ERROR: Node.js installation did not complete. Please install from https://nodejs.org/ and re-run.',
    '    pause',
    '    exit /b 1',
    ')',
    'for /f "delims=" %%V in (\'"%NODE_EXE%" --version\') do echo Node.js version: %%V',
    '',
    'echo.',
    'echo [4/6] Installing LocalBridge Print Agent script...',
    'if exist "%~dp0localbridge-print-agent.mjs" (',
    '    copy /y "%~dp0localbridge-print-agent.mjs" "%AGENT_DIR%\\localbridge-print-agent.mjs" >nul',
    ') else (',
    `    curl.exe -fsSL ${curlAuthArg}"%HOST_URL%/api/agent/script" -o "%AGENT_DIR%\\localbridge-print-agent.mjs" 2>nul`,
    '    if errorlevel 1 (',
    '        powershell -NoProfile -ExecutionPolicy Bypass -Command ^',
    `          "${psAuthHeader}Invoke-WebRequest -UseBasicParsing -Headers $headers -Uri '${cleanServerUrl}/api/agent/script' -OutFile '%AGENT_DIR%\\localbridge-print-agent.mjs'"`,
    '    )',
    ')',
    'if not exist "%AGENT_DIR%\\localbridge-print-agent.mjs" (',
    `    echo ERROR: Could not obtain localbridge-print-agent.mjs from ${cleanServerUrl}.`,
    '    echo Make sure the host PC is online at this IP, or generate a pairing token in Printers ^& Queue if PIN protection is active.',
    '    pause',
    '    exit /b 1',
    ')',
    '',
    'echo.',
    'echo [5/6] Creating background auto-reconnect launcher & Windows Scheduled Task...',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command ^',
    '  "$dir = $env:AGENT_DIR; $node = $env:NODE_EXE; ' +
      "$batLines = @('@echo off', 'setlocal', ('cd /d \"' + $dir + '\"'), ('if /I \"' + '%' + '~1\"==\"--boot\" timeout /t 10 /nobreak >nul'), ':LOOP', ('\"' + $node + '\" \"' + (Join-Path $dir 'localbridge-print-agent.mjs') + '\" --server \"${cleanServerUrl}\"${tokenArg}${shareArg} >> \"' + (Join-Path $dir 'agent.log') + '\" 2>&1'), 'timeout /t 5 /nobreak >nul', 'goto LOOP'); " +
      '[IO.File]::WriteAllLines((Join-Path $dir \'run-agent.bat\'), $batLines, [Text.Encoding]::ASCII); ' +
      "$vbsLines = @('Set WshShell = CreateObject(\"WScript.Shell\")', 'WshShell.Run Chr(34) & WScript.Arguments(0) & Chr(34) & \" --boot\", 0, False'); " +
      '[IO.File]::WriteAllLines((Join-Path $dir \'run-agent-hidden.vbs\'), $vbsLines, [Text.Encoding]::ASCII)"',
    '',
    'REM Best-effort stop any existing hidden agent and register auto-start at Windows sign-in',
    'taskkill /F /FI "WINDOWTITLE eq DragonGroup LocalBridge*" >nul 2>&1',
    'schtasks /Create /F /TN "DragonGroupLocalBridgePrintAgent" /SC ONLOGON /RL HIGHEST /TR "wscript.exe //B \\"%AGENT_DIR%\\run-agent-hidden.vbs\\" \\"%AGENT_DIR%\\run-agent.bat\\"" >nul 2>&1',
    'if errorlevel 1 (',
    '    schtasks /Create /F /TN "DragonGroupLocalBridgePrintAgent" /SC ONLOGON /TR "wscript.exe //B \\"%AGENT_DIR%\\run-agent-hidden.vbs\\" \\"%AGENT_DIR%\\run-agent.bat\\"" >nul 2>&1',
    ')',
    '',
    'REM Create Startup folder shortcut fallback for environments without Scheduled Task permission',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command ^',
    '  "$s = New-Object -ComObject WScript.Shell; ' +
      '$lnk = $s.CreateShortcut((Join-Path $env:APPDATA \'Microsoft\\Windows\\Start Menu\\Programs\\Startup\\DragonGroupLocalBridgePrintAgent.lnk\')); ' +
      '$lnk.TargetPath = \'wscript.exe\'; ' +
      '$lnk.Arguments = \'//B "\' + $env:AGENT_DIR + \'\\run-agent-hidden.vbs" "\' + $env:AGENT_DIR + \'\\run-agent.bat"\'; ' +
      '$lnk.WorkingDirectory = $env:AGENT_DIR; ' +
      '$lnk.Save()" >nul 2>&1',
    '',
    'REM Best-effort firewall rule for local LAN printer discovery',
    'netsh advfirewall firewall add rule name="DragonGroup LocalBridge Print Agent" dir=out action=allow program="%NODE_EXE%" enable=yes >nul 2>&1',
    '',
    'echo.',
    'echo [6/6] Starting LocalBridge Print Agent in background...',
    'wscript.exe //B "%AGENT_DIR%\\run-agent-hidden.vbs" "%AGENT_DIR%\\run-agent.bat"',
    'timeout /t 2 /nobreak >nul',
    '',
    `curl.exe -fsS --max-time 3 "%HOST_URL%/api/health" >nul 2>&1`,
    'if %errorlevel% equ 0 (',
    `    echo [OK] Connected to Host at ${cleanServerUrl}.`,
    '    echo      Local printers on this PC are now shared with your LAN!',
    ') else (',
    `    echo [WAITING] Host ${cleanServerUrl} is offline right now.`,
    '    echo           Background agent is running and will auto-connect as soon as Host starts.',
    ')',
    'echo.',
    'echo Agent Folder: %AGENT_DIR%',
    'echo Startup Task: DragonGroupLocalBridgePrintAgent (runs automatically at Windows sign-in)',
    'echo.',
    'pause',
    '',
  ];

  return lines.join('\r\n');
}

