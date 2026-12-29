import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { promisify } from 'node:util';
import type { PrintJob, PrinterTarget } from '../src/types.ts';

const execFileAsync = promisify(execFile);

export interface OsPrinterDiscoveryResult {
  printers: PrinterTarget[];
  available: boolean;
  message: string;
}

export function isValidLanHost(host: string): boolean {
  const trimmed = host.trim();
  if (!trimmed || trimmed.length > 253) return false;
  if (trimmed === '169.254.169.254') return false;
  const ipv4Regex =
    /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
  const hostRegex = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
  return ipv4Regex.test(trimmed) || hostRegex.test(trimmed);
}

export async function discoverOsPrinters(): Promise<OsPrinterDiscoveryResult> {
  const hostName = os.hostname();

  if (process.platform === 'win32') {
    try {
      const psScript = [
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
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }
      );
      const raw = stdout.trim();
      if (!raw) {
        return {
          printers: [],
          available: true,
          message: 'Windows Print Spooler active — no local driver printers found.',
        };
      }
      const parsed = JSON.parse(raw) as
        | Array<{
            Name?: string;
            DriverName?: string;
            PortName?: string;
            Offline?: boolean;
            Busy?: boolean;
            Default?: boolean;
          }>
        | {
            Name?: string;
            DriverName?: string;
            PortName?: string;
            Offline?: boolean;
            Busy?: boolean;
            Default?: boolean;
          };
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const printers: PrinterTarget[] = rows
        .filter((row) => typeof row.Name === 'string' && row.Name.trim().length > 0)
        .map((row) => {
          const name = row.Name!.trim();
          return {
            id: `host-os:${name}`,
            name,
            sourceType: 'host-os-driver',
            hostMachineName: hostName,
            osDriverName: name,
            driverDetail: [row.DriverName, row.PortName].filter(Boolean).join(' · ') || 'Windows Driver',
            status: row.Offline ? 'offline' : row.Busy ? 'busy' : 'ready',
            isDefault: Boolean(row.Default),
            capabilities: {
              duplex: true,
              color: true,
              maxCopies: 99,
            },
          };
        });
      return {
        printers,
        available: true,
        message: `Windows Print Spooler active (${printers.length} driver printer${printers.length === 1 ? '' : 's'} detected).`,
      };
    } catch {
      return {
        printers: [],
        available: false,
        message: 'Could not query Windows Print Spooler.',
      };
    }
  }

  // macOS & Linux (CUPS)
  try {
    let schedulerRunning = true;
    try {
      const { stdout: schedOut } = await execFileAsync('lpstat', ['-r'], { timeout: 3000 });
      if (/not running/i.test(schedOut)) {
        schedulerRunning = false;
      }
    } catch {
      // lpstat -r may fail when cupsd socket is down; check lpstat -p below
    }

    if (!schedulerRunning) {
      return {
        printers: [],
        available: false,
        message:
          process.platform === 'linux'
            ? 'CUPS print service is stopped on this Linux host. Start it with: sudo systemctl enable --now cups'
            : 'CUPS scheduler is stopped on this host.',
      };
    }

    const { stdout } = await execFileAsync('lpstat', ['-p', '-d'], { timeout: 4000 });
    const lines = stdout.split(/\r?\n/);
    let defaultPrinter = '';
    const printers: PrinterTarget[] = [];
    const seen = new Set<string>();

    for (const line of lines) {
      const defMatch = line.match(/^system default destination:\s*(.+)$/i);
      if (defMatch) {
        defaultPrinter = defMatch[1].trim();
        continue;
      }
      const pMatch = line.match(/^printer\s+(\S+)\s+(.+)$/i);
      if (pMatch) {
        const name = pMatch[1].trim();
        if (seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        const detail = pMatch[2].trim();
        const isDisabled = /disabled|offline/i.test(detail);
        const isBusy = /printing|processing/i.test(detail);
        printers.push({
          id: `host-os:${name}`,
          name,
          sourceType: 'host-os-driver',
          hostMachineName: hostName,
          osDriverName: name,
          driverDetail: `CUPS · ${detail}`,
          status: isDisabled ? 'offline' : isBusy ? 'busy' : 'ready',
          isDefault: false,
          capabilities: {
            duplex: true,
            color: true,
            maxCopies: 99,
          },
        });
      }
    }

    for (const p of printers) {
      if (defaultPrinter && p.osDriverName === defaultPrinter) {
        p.isDefault = true;
      }
    }

    return {
      printers,
      available: true,
      message:
        printers.length > 0
          ? `CUPS spooler active (${printers.length} printer${printers.length === 1 ? '' : 's'} detected).`
          : 'CUPS spooler active — no local printers configured yet.',
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : '';
    const cupsDown = /bad file descriptor|connection refused|unable to connect|scheduler/i.test(
      errMsg
    );
    return {
      printers: [],
      available: false,
      message: cupsDown
        ? 'CUPS print service is not running on this Linux host. Start it with: sudo systemctl enable --now cups'
        : 'No local OS print spooler detected in this environment. Attach a LAN Print Bridge from a PC with driver printers, or add a System / Network printer.',
    };
  }
}

export async function probeTcpEndpoint(host: string, port: number): Promise<boolean> {
  if (!isValidLanHost(host) || port < 1 || port > 65535) return false;
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 2200);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(false);
    });
  });
}

export async function dispatchHostOsPrint(
  printer: PrinterTarget,
  filePath: string,
  job: PrintJob
): Promise<string> {
  const driverName = printer.osDriverName || printer.name;

  if (process.platform === 'win32') {
    const psScript = [
      '$ErrorActionPreference = "Stop"',
      '$file = $env:LB_PRINT_FILE',
      '$printer = $env:LB_PRINT_PRINTER',
      '$copies = [int]$env:LB_PRINT_COPIES',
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
      '    Start-Process -FilePath $f -Verb PrintTo -ArgumentList $p -WindowStyle Hidden -Wait',
      '    return',
      '  } catch {',
      '    if ($ext -eq ".pdf") {',
      '      $sumatra = @("$env:LOCALAPPDATA\\SumatraPDF\\SumatraPDF.exe", "$env:ProgramFiles\\SumatraPDF\\SumatraPDF.exe", "${env:ProgramFiles(x86)}\\SumatraPDF\\SumatraPDF.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1',
      '      if ($sumatra) { Start-Process -FilePath $sumatra -ArgumentList @("-print-to", $p, "-silent", $f) -WindowStyle Hidden -Wait; return }',
      '      $acro = @("$env:ProgramFiles\\Adobe\\Acrobat DC\\Acrobat\\Acrobat.exe", "${env:ProgramFiles(x86)}\\Adobe\\Acrobat Reader DC\\Reader\\AcroRd32.exe", "$env:ProgramFiles\\Adobe\\Acrobat Reader DC\\Reader\\AcroRd32.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1',
      '      if ($acro) { Start-Process -FilePath $acro -ArgumentList @("/t", $f, $p) -WindowStyle Hidden; Start-Sleep -Seconds 4; return }',
      '    }',
      '    throw "No Windows PrintTo handler found for $ext files on host. Install SumatraPDF or Adobe Reader on the host PC to spool PDFs to USB drivers."',
      '  }',
      '}',
      'for ($i = 0; $i -lt $copies; $i++) { Invoke-WinPrint $file $printer }',
    ].join('; ');

    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        timeout: 30_000,
        env: {
          ...process.env,
          LB_PRINT_FILE: filePath,
          LB_PRINT_PRINTER: driverName,
          LB_PRINT_COPIES: String(Math.max(1, Math.min(99, job.copies))),
        },
      }
    );
    return `Spooled ${job.copies} cop${job.copies === 1 ? 'y' : 'ies'} to Windows driver "${driverName}".`;
  }

  // macOS / Linux CUPS lp command (parameterized arguments only, never shell)
  const args: string[] = [
    '-d',
    driverName,
    '-n',
    String(Math.max(1, Math.min(99, job.copies))),
  ];
  if (job.paperWidthMm && job.paperHeightMm && Number.isFinite(job.paperWidthMm) && Number.isFinite(job.paperHeightMm)) {
    const wMm = Number(job.paperWidthMm.toFixed(2));
    const hMm = Number(job.paperHeightMm.toFixed(2));
    args.push('-o', `media=Custom.${wMm}x${hMm}mm`);
  }
  if (job.orientation === 'landscape') {
    args.push('-o', 'landscape');
  }
  if (job.duplex === 'long-edge') {
    args.push('-o', 'sides=two-sided-long-edge');
  } else if (job.duplex === 'short-edge') {
    args.push('-o', 'sides=two-sided-short-edge');
  } else {
    args.push('-o', 'sides=one-sided');
  }
  // Skip ColorModel=Gray on custom-dimension thermal label jobs (already pure #000/#FFF vector)
  // so CUPS does not force 8-bit grayscale halftone dithering on 203-DPI label printers.
  if (job.colorMode === 'monochrome' && !(job.paperWidthMm && job.paperHeightMm)) {
    args.push('-o', 'ColorModel=Gray');
  }
  args.push('--', filePath);

  const { stdout } = await execFileAsync('lp', args, { timeout: 20_000 });
  return stdout.trim() || `Sent to CUPS printer "${driverName}".`;
}

export async function dispatchRaw9100Print(
  printer: PrinterTarget,
  filePath: string,
  job: PrintJob
): Promise<string> {
  const host = printer.ipAddress || '';
  const port = printer.port || 9100;
  if (!isValidLanHost(host)) {
    throw new Error('Invalid network printer host address.');
  }

  const fileBytes = await fs.promises.readFile(filePath);
  const copies = Math.max(1, Math.min(99, job.copies));

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    socket.setTimeout(15_000);

    socket.on('timeout', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error(`Timed out connecting to ${host}:${port}.`));
      }
    });

    socket.on('error', (err) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error(`TCP 9100 delivery error: ${err.message}`));
      }
    });

    socket.on('connect', () => {
      for (let i = 0; i < copies; i++) {
        socket.write(fileBytes);
      }
      socket.end(() => {
        if (!settled) {
          settled = true;
          resolve(
            `Streamed ${fileBytes.length} bytes (${copies}x) to ${host}:${port}.`
          );
        }
      });
    });
  });
}

function buildIppAttribute(tag: number, name: string, value: Buffer): Buffer {
  const nameBuf = Buffer.from(name, 'utf8');
  const header = Buffer.alloc(5);
  header.writeUInt8(tag, 0);
  header.writeUInt16BE(nameBuf.length, 1);
  // length of value is placed after name
  const valLen = Buffer.alloc(2);
  valLen.writeUInt16BE(value.length, 0);
  return Buffer.concat([
    Buffer.from([tag]),
    header.subarray(1, 3),
    nameBuf,
    valLen,
    value,
  ]);
}

export async function dispatchIppPrint(
  printer: PrinterTarget,
  filePath: string,
  job: PrintJob
): Promise<string> {
  const host = printer.ipAddress || '';
  const port = printer.port || 631;
  const ippPath = printer.ippPath?.startsWith('/')
    ? printer.ippPath
    : '/ipp/print';
  if (!isValidLanHost(host)) {
    throw new Error('Invalid IPP printer host address.');
  }

  const printerUri = `ipp://${host}:${port}${ippPath}`;
  const fileBytes = await fs.promises.readFile(filePath);

  // IPP/1.1 Print-Job (op 0x0002)
  const header = Buffer.alloc(8);
  header.writeUInt8(1, 0); // major 1
  header.writeUInt8(1, 1); // minor 1
  header.writeUInt16BE(0x0002, 2); // Print-Job
  header.writeUInt32BE(1, 4); // request-id

  const copiesBuf = Buffer.alloc(4);
  copiesBuf.writeInt32BE(Math.max(1, Math.min(99, job.copies)), 0);

  const attrs = Buffer.concat([
    Buffer.from([0x01]), // operation-attributes-tag
    buildIppAttribute(0x47, 'attributes-charset', Buffer.from('utf-8', 'utf8')),
    buildIppAttribute(0x48, 'attributes-natural-language', Buffer.from('en', 'utf8')),
    buildIppAttribute(0x45, 'printer-uri', Buffer.from(printerUri, 'utf8')),
    buildIppAttribute(0x42, 'requesting-user-name', Buffer.from(job.submittedBy.slice(0, 64), 'utf8')),
    buildIppAttribute(0x42, 'job-name', Buffer.from(job.fileName.slice(0, 128), 'utf8')),
    Buffer.from([0x02]), // job-attributes-tag
    buildIppAttribute(0x21, 'copies', copiesBuf),
    Buffer.from([0x03]), // end-of-attributes-tag
  ]);

  const payload = Buffer.concat([header, attrs, fileBytes]);

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: host,
        port,
        path: ippPath,
        method: 'POST',
        timeout: 15_000,
        headers: {
          'Content-Type': 'application/ipp',
          'Content-Length': payload.length,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          if ((res.statusCode || 500) >= 400) {
            reject(new Error(`IPP server responded with HTTP ${res.statusCode}.`));
            return;
          }
          const ippStatus = body.length >= 4 ? body.readUInt16BE(2) : 0;
          if (ippStatus >= 0x0400) {
            reject(new Error(`IPP printer rejected job (status 0x${ippStatus.toString(16)}).`));
            return;
          }
          resolve(`IPP job accepted by ${printerUri}.`);
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`IPP request to ${printerUri} timed out.`));
    });
    req.on('error', (err) => {
      reject(new Error(`IPP connection failed: ${err.message}`));
    });
    req.write(payload);
    req.end();
  });
}
