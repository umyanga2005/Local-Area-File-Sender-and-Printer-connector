export function generatePrintAgentScript(defaultServerUrl: string): string {
  return `#!/usr/bin/env node
/**
 * LocalBridge LAN — Workstation Print Bridge Agent
 * Zero-dependency Node.js bridge that shares USB / driver-installed printers
 * on this workstation with every device on your Local Area Network.
 *
 * Usage:
 *   node localbridge-print-agent.mjs --server ${defaultServerUrl}
 *   node localbridge-print-agent.mjs --server ${defaultServerUrl} --token <PAIRING_TOKEN>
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

function parseArgs(argv) {
  const out = {
    server: ${JSON.stringify(defaultServerUrl)},
    token: '',
    name: os.hostname(),
    extraPrinters: [],
  };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--server' && argv[i + 1]) out.server = argv[++i];
    else if (argv[i] === '--token' && argv[i + 1]) out.token = argv[++i];
    else if (argv[i] === '--name' && argv[i + 1]) out.name = argv[++i];
    else if (argv[i] === '--printer' && argv[i + 1]) {
      const raw = argv[++i];
      for (const item of raw.split(',')) {
        const clean = item.trim();
        if (clean) out.extraPrinters.push(clean);
      }
    }
  }
  return out;
}

const config = parseArgs(process.argv);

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
  const baseUrl = new URL(config.server);
  const isTls = baseUrl.protocol === 'https:';
  const port = Number(baseUrl.port) || (isTls ? 443 : 80);
  const wsKey = crypto.randomBytes(16).toString('base64');
  const socket = isTls
    ? tls.connect({ host: baseUrl.hostname, port, servername: baseUrl.hostname })
    : net.createConnection({ host: baseUrl.hostname, port });

  let handshakeDone = false;
  let rxBuffer = Buffer.alloc(0);
  let printerTimer = null;
  let pingTimer = null;
  let reconnectScheduled = false;
  let lastPrinterSignature = '';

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
      const printers = await discoverLocalDriverPrinters();
      console.log('Connected to', config.server);
      logPrinters(printers);

      sendJson({
        type: 'bridge:hello',
        deviceName: config.name,
        osLabel: os.platform() + ' (' + os.arch() + ')',
        token: config.token || undefined,
        printers,
      });

      printerTimer = setInterval(async () => {
        const updated = await discoverLocalDriverPrinters();
        logPrinters(updated);
        sendJson({ type: 'bridge:printers', printers: updated });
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
        // Respond to server PING with a valid RFC 6455 MASKED PONG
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
              const targetUrl = new URL(msg.downloadPath, config.server).toString();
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
    console.log('Disconnected. Reconnecting in 3s...');
    setTimeout(connectAgent, 3000);
  };

  socket.on('close', cleanupAndRetry);
  socket.on('error', (err) => {
    console.error('Socket error:', err.message);
    if (err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' || err.code === 'EHOSTUNREACH') {
      console.error('Tip: Make sure the Linux host server is running and port 3000 is allowed (sudo ufw allow 3000/tcp).');
    }
    cleanupAndRetry();
  });
}

console.log('Starting LocalBridge LAN Print Agent for', config.name, '->', config.server);
connectAgent();
`;
}
