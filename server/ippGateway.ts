import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import zlib from 'node:zlib';
import type { PrinterTarget } from '../src/types.ts';
import { convertRasterToPdfIfNeeded } from './rasterToPdf.ts';
import { resolveSpoolPath } from './storage.ts';

export const IPP_OP_PRINT_JOB = 0x0002;
export const IPP_OP_VALIDATE_JOB = 0x0004;
export const IPP_OP_CREATE_JOB = 0x0005;
export const IPP_OP_SEND_DOCUMENT = 0x0006;
export const IPP_OP_CANCEL_JOB = 0x0008;
export const IPP_OP_GET_JOB_ATTRIBUTES = 0x0009;
export const IPP_OP_GET_JOBS = 0x000a;
export const IPP_OP_GET_PRINTER_ATTRIBUTES = 0x000b;

export interface IppParsedAttribute {
  tag: number;
  name: string;
  values: Buffer[];
}

export interface ParsedIppRequest {
  versionMajor: number;
  versionMinor: number;
  operationId: number;
  requestId: number;
  attributes: Map<string, { tag: number; values: Buffer[] }>;
  documentBytes: Buffer;
}

export function getStablePrinterKey(printer: PrinterTarget): string {
  if (printer.sourceType === 'host-os-driver') {
    return `host-os:${printer.osDriverName || printer.name}`;
  }
  if (printer.sourceType === 'remote-agent-driver') {
    return `agent-driver:${printer.hostMachineName}:${printer.osDriverName || printer.name}`;
  }
  return printer.id;
}

export function getDeterministicPrinterUuid(seed: string): string {
  const hash = crypto.createHash('sha1').update(`localbridge-ipp:${seed}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function parseIppRequest(buf: Buffer): ParsedIppRequest {
  if (buf.length < 9) {
    throw new Error('Malformed IPP request (too short).');
  }
  const versionMajor = buf.readUInt8(0);
  const versionMinor = buf.readUInt8(1);
  const operationId = buf.readUInt16BE(2);
  const requestId = buf.readUInt32BE(4);

  const attributes = new Map<string, { tag: number; values: Buffer[] }>();
  let offset = 8;
  let lastAttrName = '';

  while (offset < buf.length) {
    const tag = buf.readUInt8(offset);
    offset += 1;

    if (tag === 0x03) {
      // end-of-attributes-tag
      break;
    }

    // Delimiter tags (operation/job/printer/unsupported/etc.)
    if (tag <= 0x0f) {
      lastAttrName = '';
      continue;
    }

    if (offset + 2 > buf.length) {
      throw new Error('Truncated IPP attribute name length.');
    }
    const nameLen = buf.readUInt16BE(offset);
    offset += 2;

    if (offset + nameLen > buf.length) {
      throw new Error('Truncated IPP attribute name.');
    }
    const name =
      nameLen > 0
        ? buf.subarray(offset, offset + nameLen).toString('utf8')
        : lastAttrName;
    offset += nameLen;

    if (offset + 2 > buf.length) {
      throw new Error('Truncated IPP attribute value length.');
    }
    const valueLen = buf.readUInt16BE(offset);
    offset += 2;

    if (offset + valueLen > buf.length) {
      throw new Error('Truncated IPP attribute value.');
    }
    const value = buf.subarray(offset, offset + valueLen);
    offset += valueLen;

    if (name) {
      lastAttrName = name;
      const existing = attributes.get(name);
      if (existing) {
        existing.values.push(value);
      } else {
        attributes.set(name, { tag, values: [value] });
      }
    }
  }

  const documentBytes = buf.subarray(offset);
  return {
    versionMajor,
    versionMinor,
    operationId,
    requestId,
    attributes,
    documentBytes,
  };
}

export function getIppStringAttr(
  req: ParsedIppRequest,
  name: string
): string | undefined {
  const entry = req.attributes.get(name);
  if (!entry || entry.values.length === 0) return undefined;
  return entry.values[0].toString('utf8').trim() || undefined;
}

export function getIppIntAttr(
  req: ParsedIppRequest,
  name: string
): number | undefined {
  const entry = req.attributes.get(name);
  if (!entry || entry.values.length === 0 || entry.values[0].length < 4) {
    return undefined;
  }
  return entry.values[0].readInt32BE(0);
}

export interface IppOutputAttr {
  tag: number;
  name: string;
  values: Buffer[];
}

export function ippStr(val: string): Buffer {
  return Buffer.from(val, 'utf8');
}

export function ippInt32(val: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(val, 0);
  return b;
}

export function ippBool(val: boolean): Buffer {
  return Buffer.from([val ? 1 : 0]);
}

export function ippRange(minVal: number, maxVal: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeInt32BE(minVal, 0);
  b.writeInt32BE(maxVal, 4);
  return b;
}

export function ippResolution(dpiX: number, dpiY: number): Buffer {
  const b = Buffer.alloc(9);
  b.writeInt32BE(dpiX, 0);
  b.writeInt32BE(dpiY, 4);
  b.writeUInt8(3, 8); // dots per inch
  return b;
}

function encodeIppAttribute(attr: IppOutputAttr): Buffer {
  const parts: Buffer[] = [];
  attr.values.forEach((valBuf, index) => {
    const nameBuf = index === 0 ? Buffer.from(attr.name, 'utf8') : Buffer.alloc(0);
    const header = Buffer.alloc(3);
    header.writeUInt8(attr.tag, 0);
    header.writeUInt16BE(nameBuf.length, 1);
    const valLen = Buffer.alloc(2);
    valLen.writeUInt16BE(valBuf.length, 0);
    parts.push(header, nameBuf, valLen, valBuf);
  });
  return Buffer.concat(parts);
}

export function buildIppResponse(
  versionMajor: number,
  versionMinor: number,
  statusCode: number,
  requestId: number,
  groups: Array<{ groupTag: number; attrs: IppOutputAttr[] }>
): Buffer {
  const safeMajor = versionMajor >= 1 && versionMajor <= 2 ? versionMajor : 1;
  const safeMinor = safeMajor === 2 ? 0 : 1;
  const header = Buffer.alloc(8);
  header.writeUInt8(safeMajor, 0);
  header.writeUInt8(safeMinor, 1);
  header.writeUInt16BE(statusCode, 2);
  header.writeUInt32BE(requestId, 4);

  const chunks: Buffer[] = [header];
  for (const group of groups) {
    chunks.push(Buffer.from([group.groupTag]));
    for (const attr of group.attrs) {
      if (attr.values.length === 0) continue;
      chunks.push(encodeIppAttribute(attr));
    }
  }
  chunks.push(Buffer.from([0x03])); // end-of-attributes-tag
  return Buffer.concat(chunks);
}

export function detectSpoolExtension(
  rawBytes: Buffer,
  declaredMime?: string,
  fileNameHint?: string
): { bytes: Buffer; ext: string; mimeType: string } {
  let bytes = rawBytes;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      bytes = zlib.gunzipSync(bytes);
    } catch {
      // Keep original payload if gzip decompression fails
    }
  }

  const headAscii = bytes.subarray(0, 64).toString('latin1');
  if (headAscii.includes('%PDF-')) {
    return { bytes, ext: 'pdf', mimeType: 'application/pdf' };
  }
  if (headAscii.startsWith('%!PS') || headAscii.includes('%!PS-Adobe')) {
    return { bytes, ext: 'ps', mimeType: 'application/postscript' };
  }
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { bytes, ext: 'png', mimeType: 'image/png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { bytes, ext: 'jpg', mimeType: 'image/jpeg' };
  }
  if (headAscii.startsWith('UNIRAST')) {
    return { bytes, ext: 'urf', mimeType: 'image/urf' };
  }
  if (headAscii.startsWith('RaS2')) {
    return { bytes, ext: 'pwg', mimeType: 'image/pwg-raster' };
  }

  const mime = (declaredMime || '').toLowerCase();
  if (mime === 'application/pdf') {
    return { bytes, ext: 'pdf', mimeType: 'application/pdf' };
  }
  if (mime === 'application/postscript') {
    return { bytes, ext: 'ps', mimeType: 'application/postscript' };
  }
  if (mime === 'image/png') {
    return { bytes, ext: 'png', mimeType: 'image/png' };
  }
  if (mime === 'image/jpeg') {
    return { bytes, ext: 'jpg', mimeType: 'image/jpeg' };
  }

  const lowerHint = (fileNameHint || '').toLowerCase();
  if (lowerHint.endsWith('.pdf')) {
    return { bytes, ext: 'pdf', mimeType: 'application/pdf' };
  }
  if (lowerHint.endsWith('.ps')) {
    return { bytes, ext: 'ps', mimeType: 'application/postscript' };
  }

  // Check if sample looks like plain UTF-8 / ASCII text
  const sample = bytes.subarray(0, Math.min(bytes.length, 1024));
  let isText = sample.length > 0;
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i];
    if (b === 0 || (b < 0x09 && b !== 0x00) || (b > 0x0d && b < 0x20 && b !== 0x1b)) {
      isText = false;
      break;
    }
  }
  if (isText) {
    return { bytes, ext: 'txt', mimeType: 'text/plain' };
  }

  return { bytes, ext: 'prn', mimeType: 'application/octet-stream' };
}

export async function writeSpoolPayloadFile(
  rawBytes: Buffer,
  declaredMime?: string,
  fileNameHint?: string
): Promise<{
  spoolName: string;
  filePath: string;
  sizeBytes: number;
  ext: string;
  mimeType: string;
}> {
  const detected = detectSpoolExtension(rawBytes, declaredMime, fileNameHint);
  const converted = convertRasterToPdfIfNeeded(detected.bytes, detected.ext);
  const finalBytes = converted ? converted.bytes : detected.bytes;
  const finalExt = converted ? converted.ext : detected.ext;
  const finalMime = converted ? converted.mimeType : detected.mimeType;

  const spoolName = `${crypto.randomUUID()}.${finalExt}`;
  const filePath = resolveSpoolPath(spoolName);
  await fs.promises.writeFile(filePath, finalBytes);
  return {
    spoolName,
    filePath,
    sizeBytes: finalBytes.length,
    ext: finalExt,
    mimeType: finalMime,
  };
}

export function generatePrinterSetupScript(
  osTarget: 'windows' | 'macos' | 'linux',
  opts: {
    printerName: string;
    ippUrl: string;
    rawPort?: number;
    hostIp?: string;
  }
): { filename: string; content: string } {
  const safeDisplayName = opts.printerName
    .replace(/[^a-zA-Z0-9 _.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48) || 'Shared Printer';
  const queueLabel = `DragonGroup - ${safeDisplayName}`;
  const cupsQueueId = `DragonGroup_${safeDisplayName.replace(/[^a-zA-Z0-9]+/g, '_')}`;
  const cleanUrl = opts.ippUrl.replace(/["'`$&;|<>]/g, '');
  const cupsIppUrl = cleanUrl.replace(/^http:\/\//i, 'ipp://');
  const cleanHost = (opts.hostIp || '').replace(/["'`$&;|<>\s]/g, '');
  const rawSocketUrl =
    opts.rawPort && cleanHost ? `socket://${cleanHost}:${opts.rawPort}` : '';

  if (osTarget === 'windows') {
    const rawPortHint =
      opts.rawPort && cleanHost
        ? `echo   Optional Raw TCP Port: ${cleanHost}:${opts.rawPort}`
        : '';
    const content = [
      '@echo off',
      'setlocal',
      `echo Registering "${queueLabel}" in Windows Print Spooler...`,
      `echo IPP URL: ${cleanUrl}`,
      rawPortHint,
      'echo.',
      'powershell -NoProfile -ExecutionPolicy Bypass -Command ^',
      `  "$url = '${cleanUrl}'; ` +
        `$name = '${queueLabel}'; ` +
        `$driver = (Get-PrinterDriver -Name 'Microsoft IPP Class Driver' -ErrorAction SilentlyContinue).Name; ` +
        `if (-not $driver) { $driver = (Get-PrinterDriver -Name 'Microsoft Print To PDF' -ErrorAction SilentlyContinue).Name }; ` +
        `if (-not $driver) { $driver = 'Generic / Text Only' }; ` +
        `try { ` +
        `  if (-not (Get-PrinterPort -Name $url -ErrorAction SilentlyContinue)) { Add-PrinterPort -Name $url -ErrorAction Stop }; ` +
        `  if (-not (Get-Printer -Name $name -ErrorAction SilentlyContinue)) { Add-Printer -Name $name -DriverName $driver -PortName $url -ErrorAction Stop }; ` +
        `  Write-Host ('Installed printer: ' + $name) -ForegroundColor Green; ` +
        `} catch { ` +
        `  Write-Host 'Direct PowerShell driver add failed; opening Windows Add Printer wizard...' -ForegroundColor Yellow; ` +
        `  Start-Process 'rundll32.exe' -ArgumentList 'printui.dll,PrintUIEntry /il'; ` +
        `}"`,
      'echo.',
      'echo If Windows opens the Add Printer wizard, choose:',
      'echo   "The printer that I want isn\'t listed" -> "Select a shared printer by name"',
      `echo   Paste: ${cleanUrl}`,
      'echo Once added, select it from Adobe Acrobat Reader, Chrome, Edge, or Word (Ctrl+P).',
      'pause',
      '',
    ]
      .filter(Boolean)
      .join('\r\n');
    return {
      filename: `${cupsQueueId}-windows.bat`,
      content,
    };
  }

  if (osTarget === 'macos') {
    const content = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `QUEUE_ID="${cupsQueueId}"`,
      `QUEUE_NAME="${queueLabel}"`,
      `IPP_URL="${cupsIppUrl}"`,
      `RAW_SOCKET_URL="${rawSocketUrl}"`,
      'echo "Adding $QUEUE_NAME ($IPP_URL) to macOS Printers & Scanners..."',
      'if ! lpadmin -p "$QUEUE_ID" -E -v "$IPP_URL" -m everywhere -D "$QUEUE_NAME" 2>/dev/null; then',
      '  if [ -n "$RAW_SOCKET_URL" ]; then',
      '    echo "IPP Everywhere declined; trying Raw TCP socket ($RAW_SOCKET_URL)..."',
      '    lpadmin -p "$QUEUE_ID" -E -v "$RAW_SOCKET_URL" -D "$QUEUE_NAME" || lpadmin -p "$QUEUE_ID" -E -v "$IPP_URL" -D "$QUEUE_NAME"',
      '  else',
      '    lpadmin -p "$QUEUE_ID" -E -v "$IPP_URL" -D "$QUEUE_NAME"',
      '  fi',
      'fi',
      'cupsenable "$QUEUE_ID" 2>/dev/null || true',
      'cupsaccept "$QUEUE_ID" 2>/dev/null || true',
      'echo "Done! \\"$QUEUE_NAME\\" is now available in Acrobat Reader, Safari, Chrome, and all macOS print dialogs."',
      'read -r -p "Press Enter to close..."',
      '',
    ].join('\n');
    return {
      filename: `${cupsQueueId}-macos.command`,
      content,
    };
  }

  const content = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `QUEUE_ID="${cupsQueueId}"`,
    `QUEUE_NAME="${queueLabel}"`,
    `IPP_URL="${cupsIppUrl}"`,
    `RAW_SOCKET_URL="${rawSocketUrl}"`,
    'SUDO=""',
    'if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then',
    '  SUDO="sudo"',
    'fi',
    'if ! command -v lpadmin >/dev/null 2>&1; then',
    '  echo "CUPS lpadmin is missing. Install CUPS first:"',
    '  echo "  sudo apt update && sudo apt install -y cups cups-client"',
    '  exit 1',
    'fi',
    'if ! lpstat -r 2>/dev/null | grep -qi "running"; then',
    '  echo "Local Linux CUPS daemon is not running. Attempting to start CUPS..."',
    '  if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files cups.service 2>/dev/null | grep -q "cups.service"; then',
    '    $SUDO systemctl enable --now cups || true',
    '  elif [ -x /etc/init.d/cups ]; then',
    '    $SUDO /etc/init.d/cups start || true',
    '  fi',
    'fi',
    'if ! lpstat -r 2>/dev/null | grep -qi "running"; then',
    '  echo "Error: CUPS print daemon (cupsd) is not running or not installed."',
    '  echo "Fix on Debian / Ubuntu / Kali Linux:"',
    '  echo "  sudo apt update && sudo apt install -y cups"',
    '  echo "  sudo systemctl enable --now cups"',
    '  exit 1',
    'fi',
    'echo "Registering $QUEUE_NAME ($IPP_URL) in Linux CUPS..."',
    'if ! $SUDO lpadmin -p "$QUEUE_ID" -E -v "$IPP_URL" -m everywhere -D "$QUEUE_NAME" 2>/dev/null; then',
    '  if [ -n "$RAW_SOCKET_URL" ]; then',
    '    echo "IPP Everywhere unavailable for this queue; trying Raw TCP socket ($RAW_SOCKET_URL)..."',
    '    if ! $SUDO lpadmin -p "$QUEUE_ID" -E -v "$RAW_SOCKET_URL" -D "$QUEUE_NAME" 2>/dev/null; then',
    '      $SUDO lpadmin -p "$QUEUE_ID" -E -v "$IPP_URL" -D "$QUEUE_NAME"',
    '    fi',
    '  else',
    '    $SUDO lpadmin -p "$QUEUE_ID" -E -v "$IPP_URL" -D "$QUEUE_NAME"',
    '  fi',
    'fi',
    '$SUDO cupsenable "$QUEUE_ID" 2>/dev/null || true',
    '$SUDO cupsaccept "$QUEUE_ID" 2>/dev/null || true',
    'echo "Done! \\"$QUEUE_NAME\\" is now ready in PDF viewers, LibreOffice, Chrome, and Firefox."',
    '',
  ].join('\n');
  return {
    filename: `${cupsQueueId}-linux.sh`,
    content,
  };
}

export function generateAllPrintersWindowsSetupScript(
  entries: Array<{ printerName: string; ippUrl: string }>,
  hostOrigin: string
): { filename: string; content: string } {
  const lines: string[] = [
    '@echo off',
    'setlocal enabledelayedexpansion',
    'title DragonGroup LocalBridge - Install All Shared LAN Printers',
    'echo ============================================================',
    'echo   DragonGroup LocalBridge LAN - Windows Shared Printer Setup',
    `echo   Host Hub: ${hostOrigin}`,
    'echo ============================================================',
    'echo.',
  ];

  if (entries.length === 0) {
    lines.push(
      'echo No shared printers are currently published on the host.',
      'echo Start the host app or client Print Bridge PC first, then re-download this script.',
      'pause',
      'exit /b 1'
    );
  } else {
    const psItems = entries
      .map((item) => {
        const cleanName =
          'DragonGroup - ' +
          item.printerName
            .replace(/[^a-zA-Z0-9 _.-]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 48);
        const cleanUrl = item.ippUrl.replace(/['"`$&;|<>]/g, '');
        return `@{ Name = '${cleanName.replace(/'/g, "''")}'; Url = '${cleanUrl}' }`;
      })
      .join(', ');

    lines.push(
      `echo Installing ${entries.length} shared LAN printer(s) via Microsoft IPP Class Driver...`,
      'echo.',
      'powershell -NoProfile -ExecutionPolicy Bypass -Command ^',
      `  "$items = @(${psItems}); ` +
        `$driver = (Get-PrinterDriver -Name 'Microsoft IPP Class Driver' -ErrorAction SilentlyContinue).Name; ` +
        `if (-not $driver) { $driver = (Get-PrinterDriver -Name 'Microsoft Print To PDF' -ErrorAction SilentlyContinue).Name }; ` +
        `if (-not $driver) { $driver = 'Generic / Text Only' }; ` +
        `$ok = 0; $fail = 0; ` +
        `foreach ($item in $items) { ` +
        `  try { ` +
        `    if (-not (Get-PrinterPort -Name $item.Url -ErrorAction SilentlyContinue)) { Add-PrinterPort -Name $item.Url -ErrorAction Stop }; ` +
        `    if (-not (Get-Printer -Name $item.Name -ErrorAction SilentlyContinue)) { Add-Printer -Name $item.Name -DriverName $driver -PortName $item.Url -ErrorAction Stop }; ` +
        `    Write-Host ('[OK] ' + $item.Name + ' -> ' + $item.Url) -ForegroundColor Green; ` +
        `    $ok++; ` +
        `  } catch { ` +
        `    Write-Host ('[WARN] Could not auto-add ' + $item.Name + ': ' + $_.Exception.Message) -ForegroundColor Yellow; ` +
        `    $fail++; ` +
        `  } ` +
        `}; ` +
        `Write-Host ('Finished: ' + $ok + ' added, ' + $fail + ' failed.'); ` +
        `if ($fail -gt 0) { Write-Host 'Opening Windows Add Printer wizard for manual fallback...'; Start-Process 'rundll32.exe' -ArgumentList 'printui.dll,PrintUIEntry /il' }"`,
      'echo.',
      'echo You can now print from Word, Excel, Adobe Acrobat, Chrome, and Edge (Ctrl+P).',
      'pause',
      ''
    );
  }

  return {
    filename: 'DragonGroup-All-Shared-Printers-windows.bat',
    content: lines.join('\r\n'),
  };
}

export interface RawGatewayStatus {
  port: number;
  active: boolean;
  error?: string;
}

export class RawTcp9100Manager {
  private servers = new Map<
    string,
    { port: number; server: net.Server; active: boolean; error?: string }
  >();

  getStatus(printerKey: string): RawGatewayStatus | undefined {
    const entry = this.servers.get(printerKey);
    if (!entry) return undefined;
    return {
      port: entry.port,
      active: entry.active,
      error: entry.error,
    };
  }

  stop(printerKey: string): void {
    const entry = this.servers.get(printerKey);
    if (!entry) return;
    this.servers.delete(printerKey);
    try {
      entry.server.close();
    } catch {
      // ignore
    }
  }

  stopAll(): void {
    for (const key of Array.from(this.servers.keys())) {
      this.stop(key);
    }
  }

  async ensureListener(
    printerKey: string,
    port: number,
    maxBytes: number,
    onJobReceived: (payload: {
      bytes: Buffer;
      remoteIp: string;
    }) => Promise<void>
  ): Promise<RawGatewayStatus> {
    const existing = this.servers.get(printerKey);
    if (existing && existing.port === port && existing.active) {
      return { port: existing.port, active: true };
    }
    this.stop(printerKey);

    return new Promise((resolve) => {
      const server = net.createServer((socket) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let overflow = false;
        let settled = false;
        const remoteIp = socket.remoteAddress || 'LAN Client';

        socket.setTimeout(30_000);

        const finalize = async () => {
          if (settled) return;
          settled = true;
          if (overflow || total === 0) return;
          const bytes = Buffer.concat(chunks);
          try {
            await onJobReceived({ bytes, remoteIp });
          } catch (err) {
            console.warn('Raw 9100 gateway dispatch error:', err);
          }
        };

        socket.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            overflow = true;
            socket.destroy();
            return;
          }
          chunks.push(chunk);
        });

        socket.on('timeout', () => {
          socket.end();
          void finalize();
        });

        socket.on('end', () => {
          void finalize();
        });

        socket.on('close', () => {
          void finalize();
        });

        socket.on('error', () => {
          settled = true;
        });
      });

      const entry = {
        port,
        server,
        active: false,
        error: undefined as string | undefined,
      };
      this.servers.set(printerKey, entry);

      server.once('error', (err: NodeJS.ErrnoException) => {
        entry.active = false;
        entry.error =
          err.code === 'EADDRINUSE'
            ? `TCP port ${port} is already in use on this host.`
            : err.message;
        resolve({ port, active: false, error: entry.error });
      });

      server.listen(port, '0.0.0.0', () => {
        entry.active = true;
        entry.error = undefined;
        resolve({ port, active: true });
      });
    });
  }
}
