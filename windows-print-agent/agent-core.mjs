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
  '  Get-ChildItem "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Print\\Printers" | ForEach-Object {',
  '    $props = Get-ItemProperty $_.PSPath',
  '    $pName = if ($props.Name) { $props.Name } else { $_.PSChildName }',
  '    Add-Entry $pName $props."Printer Driver" $props.Port $false $false $false',
  '  }',
  '} catch {}',
  'try {',
  '  Get-ChildItem "HKCU:\\Printers\\Connections" | ForEach-Object {',
  '    $unc = $_.PSChildName -replace ",", "\\\\"',
  '    Add-Entry $unc "Windows Network Driver" "Registry" $false $false $false',
  '  }',
  '} catch {}',
  '$list = @($map.Values)',
  'if ($list.Count -eq 0) { "[]" } else { ConvertTo-Json -InputObject $list -Compress }',
].join('\n');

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

export async function discoverLocalDriverPrinters(deviceName) {
  const hostName = deviceName || os.hostname();
  if (process.platform === 'win32') {
    try {
      const encoded = Buffer.from(WINDOWS_DISCOVER_PS, 'utf16le').toString('base64');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }
      );
      const raw = stdout.trim();
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      return rows
        .filter((r) => r && r.Name)
        .map((r) => ({
          name: String(r.Name).trim(),
          osDriverName: String(r.Name).trim(),
          driverDetail: [r.DriverName, r.PortName].filter(Boolean).join(' · ') || 'Windows Driver',
          hostMachineName: hostName,
          status: r.Offline ? 'offline' : r.Busy ? 'busy' : 'ready',
          isDefault: Boolean(r.Default),
        }));
    } catch {
      return [];
    }
  }

  try {
    const { stdout } = await execFileAsync('lpstat', ['-p', '-d'], { timeout: 5000 });
    const lines = stdout.split(/\r?\n/);
    let defName = '';
    const list = [];
    for (const line of lines) {
      const d = line.match(/^system default destination:\s*(.+)$/i);
      if (d) {
        defName = d[1].trim();
        continue;
      }
      const m = line.match(/^printer\s+(\S+)\s+(.+)$/i);
      if (m) {
        const name = m[1].trim();
        const detail = m[2].trim();
        list.push({
          name,
          osDriverName: name,
          driverDetail: `CUPS · ${detail}`,
          hostMachineName: hostName,
          status: /disabled|offline/i.test(detail)
            ? 'offline'
            : /printing|processing/i.test(detail)
              ? 'busy'
              : 'ready',
          isDefault: false,
        });
      }
    }
    for (const p of list) {
      if (defName && p.osDriverName === defName) p.isDefault = true;
    }
    return list;
  } catch {
    return [];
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
      '      $sumatra = @("$env:LOCALAPPDATA\\SumatraPDF\\SumatraPDF.exe", "$env:ProgramFiles\\SumatraPDF\\SumatraPDF.exe", "$pf86\\SumatraPDF\\SumatraPDF.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1',
      '      if ($sumatra) { Start-Process -FilePath $sumatra -ArgumentList @("-print-to", $p, "-silent", $f) -WindowStyle Hidden -Wait; return }',
      '      $acro = @("$env:ProgramFiles\\Adobe\\Acrobat DC\\Acrobat\\Acrobat.exe", "$pf86\\Adobe\\Acrobat Reader DC\\Reader\\AcroRd32.exe", "$env:ProgramFiles\\Adobe\\Acrobat Reader DC\\Reader\\AcroRd32.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1',
      '      if ($acro) { Start-Process -FilePath $acro -ArgumentList @("/t", $f, $p) -WindowStyle Hidden; Start-Sleep -Seconds 4; return }',
      '    }',
      '    throw "No Windows PrintTo handler found for $ext files on this PC. Install SumatraPDF or Adobe Reader to spool PDFs."',
      '  }',
      '}',
      'for ($i = 0; $i -lt $copies; $i++) { Invoke-WinPrint $file $printer }',
    ].join('\n');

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
    return `Spooled via Windows driver "${driverName}".`;
  }

  const args = ['-d', driverName, '-n', String(copies)];
  if (job.orientation === 'landscape') args.push('-o', 'landscape');
  if (job.duplex === 'long-edge') args.push('-o', 'sides=two-sided-long-edge');
  else if (job.duplex === 'short-edge') args.push('-o', 'sides=two-sided-short-edge');
  args.push('--', filePath);
  const { stdout } = await execFileAsync('lp', args, { timeout: 20_000 });
  return stdout.trim() || `Spooled via CUPS driver "${driverName}".`;
}

function downloadFileToTemp(urlString, fileName, pairingToken) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const transport = parsed.protocol === 'https:' ? https : http;
    const safeName = path.basename(fileName || 'job.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
    const tempPath = path.join(os.tmpdir(), `lb-print-${crypto.randomUUID()}-${safeName}`);

    const req = transport.get(
      parsed,
      { headers: pairingToken ? { Authorization: `Bearer ${pairingToken}` } : {} },
      (res) => {
        if ((res.statusCode || 500) >= 400) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} downloading print file.`));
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

export function createPrintAgentController(initialConfig, onStateChange) {
  let config = {
    serverUrl: initialConfig?.serverUrl || 'http://192.168.1.250:3000',
    fallbackUrls: Array.isArray(initialConfig?.fallbackUrls) ? initialConfig.fallbackUrls : [],
    pairingToken: initialConfig?.pairingToken || '',
    deviceName: initialConfig?.deviceName || os.hostname(),
    paused: Boolean(initialConfig?.paused),
  };

  let state = {
    status: config.paused ? 'paused' : 'connecting',
    activeServerUrl: config.serverUrl,
    discoveredFallbackUrls: [...config.fallbackUrls],
    detail: config.paused
      ? 'Printer sharing paused.'
      : `Connecting to ${config.serverUrl}...`,
    printers: [],
    lastConnectedAt: null,
    lastError: null,
    jobsCompleted: 0,
  };

  let activeSocket = null;
  let reconnectTimer = null;
  let printerTimer = null;
  let pingTimer = null;
  let generation = 0;
  let stopped = false;
  let urlCandidateIndex = 0;
  let consecutiveAttemptsOnCurrentUrl = 0;

  const getCandidateUrls = () => {
    const rawList = [config.serverUrl, ...(config.fallbackUrls || [])];
    const dedup = [];
    const seen = new Set();
    for (const raw of rawList) {
      try {
        const parsed = new URL(String(raw || '').trim());
        const origin = `${parsed.protocol}//${parsed.host}`;
        if (!seen.has(origin)) {
          seen.add(origin);
          dedup.push(origin);
        }
      } catch {
        // skip invalid fallback URL
      }
    }
    return dedup.length > 0 ? dedup : [config.serverUrl];
  };

  const fetchLanFallbackUrls = (baseOrigin) =>
    new Promise((resolve) => {
      try {
        const target = new URL('/api/lan-urls', baseOrigin);
        const client = target.protocol === 'https:' ? https : http;
        const headers = {};
        if (config.pairingToken) {
          headers['x-pairing-token'] = config.pairingToken;
          headers.Authorization = `Bearer ${config.pairingToken}`;
        }
        const req = client.get(
          target,
          { headers, timeout: 4000, rejectUnauthorized: false },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              if (res.statusCode !== 200) {
                resolve(null);
                return;
              }
              try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                resolve(Array.isArray(parsed?.fallbackUrls) ? parsed.fallbackUrls : null);
              } catch {
                resolve(null);
              }
            });
          }
        );
        req.on('error', () => resolve(null));
        req.on('timeout', () => {
          req.destroy();
          resolve(null);
        });
      } catch {
        resolve(null);
      }
    });

  const notify = (patch) => {
    state = { ...state, ...patch };
    if (typeof onStateChange === 'function') {
      try {
        onStateChange({ ...state });
      } catch {
        // ignore listener failure
      }
    }
  };

  const clearConnectionTimers = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (printerTimer) {
      clearInterval(printerTimer);
      printerTimer = null;
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const closeActiveSocket = () => {
    clearConnectionTimers();
    if (activeSocket) {
      try {
        activeSocket.removeAllListeners();
        activeSocket.destroy();
      } catch {
        // ignore
      }
      activeSocket = null;
    }
  };

  const connectInternal = (gen) => {
    if (stopped || gen !== generation) return;
    clearConnectionTimers();

    if (config.paused) {
      notify({
        status: 'paused',
        detail: 'Printer sharing paused from tray menu.',
      });
      return;
    }

    const candidates = getCandidateUrls();
    const selectedOrigin = candidates[urlCandidateIndex % candidates.length] || config.serverUrl;

    let baseUrl;
    let isTls = false;
    let port = 80;
    try {
      baseUrl = new URL(selectedOrigin);
      isTls = baseUrl.protocol === 'https:';
      port = Number(baseUrl.port) || (isTls ? 443 : 80);
    } catch {
      notify({
        status: 'waiting-host',
        lastError: `Invalid Host Server URL: ${config.serverUrl}`,
        detail: 'Enter a valid Host URL (for example http://192.168.1.250:3000).',
      });
      return;
    }

    notify({
      status: 'connecting',
      activeServerUrl: selectedOrigin,
      detail:
        candidates.length > 1 && urlCandidateIndex % candidates.length !== 0
          ? `Trying fallback Host ${baseUrl.origin}...`
          : `Connecting to ${baseUrl.origin}...`,
    });

    const socket = isTls
      ? tls.connect({ host: baseUrl.hostname, port, servername: baseUrl.hostname })
      : net.createConnection({ host: baseUrl.hostname, port });
    activeSocket = socket;

    const wsKey = crypto.randomBytes(16).toString('base64');
    let handshakeDone = false;
    let rxBuffer = Buffer.alloc(0);
    let reconnectScheduled = false;

    const scheduleRetry = (reason) => {
      if (stopped || gen !== generation || config.paused || reconnectScheduled) return;
      reconnectScheduled = true;
      closeActiveSocket();
      consecutiveAttemptsOnCurrentUrl += 1;
      const latestCandidates = getCandidateUrls();
      if (latestCandidates.length > 1 && consecutiveAttemptsOnCurrentUrl >= 2) {
        urlCandidateIndex = (urlCandidateIndex + 1) % latestCandidates.length;
        consecutiveAttemptsOnCurrentUrl = 0;
      }
      const nextUrl = latestCandidates[urlCandidateIndex % latestCandidates.length] || selectedOrigin;
      let nextHostLabel = baseUrl.host;
      try {
        nextHostLabel = new URL(nextUrl).host;
      } catch {
        // keep baseUrl.host
      }
      notify({
        status: state.status === 'auth-error' ? 'auth-error' : 'waiting-host',
        lastError: reason || null,
        detail:
          state.status === 'auth-error'
            ? reason || 'Host PIN or Pairing Token rejected. Open Settings to update token.'
            : latestCandidates.length > 1
              ? `Waiting for Host · Next try ${nextHostLabel} in 4s...`
              : `Waiting for Host at ${baseUrl.host} · Retrying every 4s...`,
      });
      reconnectTimer = setTimeout(() => {
        connectInternal(gen);
      }, 4000);
    };

    const safeWriteFrame = (opcode, data) => {
      if (!socket.destroyed && socket.writable) {
        try {
          socket.write(createWsFrame(opcode, data));
        } catch {
          // socket closing
        }
      }
    };

    const sendJson = (obj) => safeWriteFrame(0x01, JSON.stringify(obj));

    socket.setTimeout(8_000);
    socket.on('timeout', () => {
      if (!handshakeDone) {
        scheduleRetry(`Timed out reaching ${baseUrl.host}`);
      }
    });

    socket.on(isTls ? 'secureConnect' : 'connect', () => {
      if (gen !== generation) {
        socket.destroy();
        return;
      }
      socket.setTimeout(0);
      const req = [
        'GET /ws HTTP/1.1',
        `Host: ${baseUrl.host}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        '',
        '',
      ].join('\r\n');
      socket.write(req);
    });

    socket.on('data', async (chunk) => {
      if (gen !== generation) return;
      rxBuffer = Buffer.concat([rxBuffer, chunk]);
      if (!handshakeDone) {
        const idx = rxBuffer.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = rxBuffer.subarray(0, idx).toString('utf8');
        rxBuffer = rxBuffer.subarray(idx + 4);
        if (!head.includes('101')) {
          scheduleRetry(head.split('\r\n')[0] || 'WebSocket upgrade rejected.');
          return;
        }
        handshakeDone = true;
        consecutiveAttemptsOnCurrentUrl = 0;

        void fetchLanFallbackUrls(selectedOrigin).then((discovered) => {
          if (stopped || gen !== generation || !Array.isArray(discovered) || discovered.length === 0) {
            return;
          }
          const filtered = discovered.filter((u) => typeof u === 'string' && u !== config.serverUrl);
          config.fallbackUrls = filtered;
          notify({ discoveredFallbackUrls: filtered });
        });

        const printers = await discoverLocalDriverPrinters(config.deviceName);
        if (gen !== generation) return;

        notify({
          status: 'connected',
          activeServerUrl: selectedOrigin,
          lastConnectedAt: new Date().toISOString(),
          lastError: null,
          printers,
          detail: `Connected to ${baseUrl.host} · Sharing ${printers.length} printer${printers.length === 1 ? '' : 's'}`,
        });

        sendJson({
          type: 'bridge:hello',
          protocolVersion: AGENT_PROTOCOL_VERSION,
          deviceName: config.deviceName,
          osLabel: `${os.platform()} (${os.arch()})`,
          token: config.pairingToken || undefined,
          printers,
          shares: [],
          remoteBrowseEnabled: false,
        });

        printerTimer = setInterval(async () => {
          if (gen !== generation || config.paused) return;
          const updated = await discoverLocalDriverPrinters(config.deviceName);
          if (gen !== generation) return;
          notify({
            printers: updated,
            detail: `Connected to ${baseUrl.host} · Sharing ${updated.length} printer${updated.length === 1 ? '' : 's'}`,
          });
          sendJson({ type: 'bridge:printers', printers: updated });
        }, 10_000);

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
        if (opcode === 0x0a) continue;

        if (opcode === 0x01) {
          try {
            const msg = JSON.parse(payload.toString('utf8'));
            if (msg.type === 'bridge:print_job') {
              sendJson({
                type: 'bridge:job_status',
                jobId: msg.jobId,
                status: 'spooling',
                detail: 'Downloading file from LAN Host...',
              });
              let tempFile = '';
              try {
                const targetUrl = new URL(msg.downloadPath, selectedOrigin).toString();
                tempFile = await downloadFileToTemp(targetUrl, msg.fileName, config.pairingToken);
                const detail = await printLocalFile(tempFile, msg);
                notify({ jobsCompleted: (state.jobsCompleted || 0) + 1 });
                sendJson({
                  type: 'bridge:job_status',
                  jobId: msg.jobId,
                  status: 'completed',
                  detail,
                });
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : 'Print failed.';
                notify({ lastError: errMsg });
                sendJson({
                  type: 'bridge:job_status',
                  jobId: msg.jobId,
                  status: 'failed',
                  detail: errMsg,
                });
              } finally {
                if (tempFile) fs.promises.unlink(tempFile).catch(() => {});
              }
            } else if (msg.type === 'error') {
              const errMsg = msg.message || 'Server rejected connection.';
              if (/token|pin|auth/i.test(errMsg)) {
                notify({
                  status: 'auth-error',
                  lastError: errMsg,
                  detail: 'Host requires a valid Pairing Token. Open Settings and paste token.',
                });
              } else {
                notify({ lastError: errMsg });
              }
            }
          } catch {
            // ignore malformed JSON
          }
        }
      }
    });

    socket.on('close', () => scheduleRetry('Host connection closed.'));
    socket.on('error', (err) => scheduleRetry(err?.message || 'Unable to reach Host.'));
  };

  return {
    start() {
      stopped = false;
      generation += 1;
      urlCandidateIndex = 0;
      consecutiveAttemptsOnCurrentUrl = 0;
      void discoverLocalDriverPrinters(config.deviceName).then((printers) => {
        notify({ printers });
      });
      connectInternal(generation);
    },
    async rescanNow() {
      const printers = await discoverLocalDriverPrinters(config.deviceName);
      notify({ printers });
      if (state.status === 'connected') {
        generation += 1;
        closeActiveSocket();
        connectInternal(generation);
      }
      return printers;
    },
    reconnectNow() {
      generation += 1;
      urlCandidateIndex = 0;
      consecutiveAttemptsOnCurrentUrl = 0;
      closeActiveSocket();
      connectInternal(generation);
    },
    updateConfig(next) {
      config = {
        ...config,
        ...next,
      };
      generation += 1;
      urlCandidateIndex = 0;
      consecutiveAttemptsOnCurrentUrl = 0;
      closeActiveSocket();
      connectInternal(generation);
    },
    setPaused(paused) {
      config.paused = Boolean(paused);
      generation += 1;
      closeActiveSocket();
      connectInternal(generation);
    },
    stop() {
      stopped = true;
      generation += 1;
      closeActiveSocket();
    },
    getState() {
      return { ...state };
    },
  };
}
