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
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function parseArgs(argv) {
  const out = { server: ${JSON.stringify(defaultServerUrl)}, token: '', name: os.hostname() };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--server' && argv[i + 1]) out.server = argv[++i];
    else if (argv[i] === '--token' && argv[i + 1]) out.token = argv[++i];
    else if (argv[i] === '--name' && argv[i + 1]) out.name = argv[++i];
  }
  return out;
}

const config = parseArgs(process.argv);

async function discoverLocalDriverPrinters() {
  const hostName = config.name || os.hostname();
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-Printer | Select-Object Name,DriverName,PortName,PrinterStatus,Default | ConvertTo-Json -Compress',
        ],
        { timeout: 6000 }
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
          status: String(r.PrinterStatus || '').toLowerCase() === 'offline' || r.PrinterStatus === 7 ? 'offline' : 'ready',
          isDefault: Boolean(r.Default),
        }));
    } catch {
      return [];
    }
  }

  try {
    const { stdout } = await execFileAsync('lpstat', ['-p', '-d'], { timeout: 4000 });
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
          status: /disabled|offline/i.test(detail) ? 'offline' : 'ready',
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
      'for ($i = 0; $i -lt $copies; $i++) {',
      '  $ext = [System.IO.Path]::GetExtension($file).ToLowerInvariant()',
      '  if ($ext -in @(".txt", ".log", ".csv", ".md", ".json", ".xml")) {',
      '    Get-Content -Raw -Path $file | Out-Printer -Name $printer',
      '  } else {',
      '    Start-Process -FilePath $file -Verb PrintTo -ArgumentList $printer -WindowStyle Hidden -Wait',
      '  }',
      '}',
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
          LB_PRINT_COPIES: String(copies),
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

// Minimal RFC 6455 WebSocket client over built-in net.Socket
function createWsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x81;
    header[1] = 0x80 | payload.length;
    mask.copy(header, 2);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(8);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.alloc(14);
    header[0] = 0x81;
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
  const port = Number(baseUrl.port) || (baseUrl.protocol === 'https:' ? 443 : 80);
  const wsKey = crypto.randomBytes(16).toString('base64');
  const socket = net.createConnection({ host: baseUrl.hostname, port });
  let handshakeDone = false;
  let rxBuffer = Buffer.alloc(0);
  let printerTimer = null;

  const sendJson = (obj) => {
    if (!socket.destroyed) socket.write(createWsFrame(JSON.stringify(obj)));
  };

  socket.on('connect', () => {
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
      console.log('Connected to', config.server, '— sharing', printers.length, 'local driver printer(s).');
      sendJson({
        type: 'bridge:hello',
        deviceName: config.name,
        osLabel: os.platform() + ' (' + os.arch() + ')',
        token: config.token || undefined,
        printers,
      });
      printerTimer = setInterval(async () => {
        const updated = await discoverLocalDriverPrinters();
        sendJson({ type: 'bridge:printers', printers: updated });
      }, 15_000);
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
      const payload = rxBuffer.subarray(offset + (masked ? 4 : 0), total);
      rxBuffer = rxBuffer.subarray(total);

      if (opcode === 0x08) {
        socket.end();
        break;
      }
      if (opcode === 0x09) {
        // Respond to ping with pong
        const pong = Buffer.alloc(2 + payload.length);
        pong[0] = 0x8a;
        pong[1] = payload.length;
        payload.copy(pong, 2);
        socket.write(pong);
        continue;
      }
      if (opcode === 0x01) {
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.type === 'bridge:print_job') {
            console.log('Receiving print job:', msg.fileName, '->', msg.osDriverName);
            sendJson({ type: 'bridge:job_status', jobId: msg.jobId, status: 'spooling', detail: 'Downloading file from LAN hub...' });
            let tempFile = '';
            try {
              const targetUrl = new URL(msg.downloadPath, config.server).toString();
              tempFile = await downloadFileToTemp(targetUrl, msg.fileName);
              const detail = await printLocalFile(tempFile, msg);
              console.log('Printed:', msg.fileName);
              sendJson({ type: 'bridge:job_status', jobId: msg.jobId, status: 'completed', detail });
            } catch (err) {
              console.error('Print error:', err.message);
              sendJson({ type: 'bridge:job_status', jobId: msg.jobId, status: 'failed', detail: err.message });
            } finally {
              if (tempFile) fs.promises.unlink(tempFile).catch(() => {});
            }
          } else if (msg.type === 'error') {
            console.error('Server error:', msg.message);
          }
        } catch {
          // ignore malformed JSON
        }
      }
    }
  });

  const cleanupAndRetry = () => {
    if (printerTimer) clearInterval(printerTimer);
    console.log('Disconnected. Reconnecting in 3s...');
    setTimeout(connectAgent, 3000);
  };

  socket.on('close', cleanupAndRetry);
  socket.on('error', (err) => {
    console.error('Socket error:', err.message);
  });
}

console.log('Starting LocalBridge LAN Print Agent for', config.name, '->', config.server);
connectAgent();
`;
}
