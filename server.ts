import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import multer from 'multer';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  AppUpdateStatus,
  ConnectedDevice,
  PrintJob,
  PrinterTarget,
  SecurityStatus,
  SharedFile,
  WorkspaceSnapshot,
  WsClientMessage,
  WsServerMessage,
} from './src/types.ts';
import { generatePrintAgentScript } from './server/agentTemplate.ts';
import {
  getLanInterfaces,
  isLocalHostAddress,
  normalizeClientIp,
} from './server/network.ts';
import { SYSTEM_OWNER } from './src/constants/branding.ts';
import { buildZipFromDirectory } from './server/zipBuilder.ts';
import {
  applyGitHubUpdate,
  checkForGitHubUpdates,
  getCurrentUpdateStatus,
  type TokenProvider,
} from './server/updater.ts';
import {
  discoverOsPrinters,
  dispatchHostOsPrint,
  dispatchIppPrint,
  dispatchRaw9100Print,
  isValidLanHost,
  probeTcpEndpoint,
} from './server/printers.ts';
import {
  browseHostFilesystem,
  createHostShareRecord,
  listHostShareContents,
  normalizeRelativePath,
  resolveHostShareTarget,
} from './server/hostShares.ts';
import {
  consumeDownloadTicket,
  consumeHostFileTicket,
  getEnvPin,
  hashPin,
  isPinRequired,
  issueAgentPairingToken,
  issueDownloadTicket,
  issueHostFileTicket,
  issueSessionToken,
  revokeAllSessions,
  verifyAgentAuth,
  verifyPin,
  verifySessionToken,
} from './server/security.ts';
import {
  VAULT_DIR,
  classifyFile,
  computeSha256,
  guessMimeType,
  loadState,
  resolveStagingPath,
  resolveVaultPath,
  sanitizeFilename,
  saveState,
} from './server/storage.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const HOST_HOSTNAME = os.hostname();
const state = loadState(HOST_HOSTNAME);

let cachedOsPrinters: PrinterTarget[] = [];
let osSpoolerAvailable = false;
let osSpoolerMessage = 'Scanning local OS printers...';

interface AgentPrinterSpec {
  name: string;
  osDriverName: string;
  driverDetail?: string;
  hostMachineName?: string;
  status?: 'ready' | 'offline' | 'busy';
  isDefault?: boolean;
}

interface WsSession {
  clientId: string;
  ws: WebSocket;
  kind: 'browser' | 'print-bridge';
  authenticated: boolean;
  isHostClient: boolean;
  deviceName: string;
  osLabel: string;
  ipAddress: string;
  connectedAt: string;
  lastHeartbeatAt: string;
  isAlive: boolean;
  bridgedPrinters: PrinterTarget[];
}

const sessions = new Map<string, WsSession>();

function getBearerToken(req: express.Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice(7).trim();
}

function isRequestAuthenticated(req: express.Request): boolean {
  if (!isPinRequired(state.security)) return true;
  const token = getBearerToken(req);
  return verifySessionToken(token);
}

function isRequestFromHost(req: express.Request): boolean {
  return isLocalHostAddress(req.socket.remoteAddress, req.socket.localAddress);
}

function getSecurityStatus(authenticated: boolean, isHostClient: boolean): SecurityStatus {
  const pinRequired = isPinRequired(state.security);
  return {
    pinRequired,
    pinConfiguredViaEnv: getEnvPin().length > 0,
    authenticated: pinRequired ? authenticated : true,
    isHostClient,
    ownerName: SYSTEM_OWNER,
    hostDisplayName: state.security.hostDisplayName,
    maxFileSizeMb: state.security.maxFileSizeMb,
  };
}

function buildAllPrinters(): PrinterTarget[] {
  const remotePrinters: PrinterTarget[] = [];
  for (const s of sessions.values()) {
    if (s.kind === 'print-bridge' && s.authenticated) {
      remotePrinters.push(...s.bridgedPrinters);
    }
  }
  return [...cachedOsPrinters, ...remotePrinters, ...state.networkPrinters];
}

function buildConnectedDevices(): ConnectedDevice[] {
  const list: ConnectedDevice[] = [];
  for (const s of sessions.values()) {
    if (!s.authenticated) continue;
    list.push({
      clientId: s.clientId,
      deviceName: s.deviceName,
      osLabel: s.osLabel,
      ipAddress: s.ipAddress,
      kind: s.kind,
      status: 'online',
      connectedAt: s.connectedAt,
      lastHeartbeatAt: s.lastHeartbeatAt,
      bridgedPrintersCount:
        s.kind === 'print-bridge' ? s.bridgedPrinters.length : undefined,
    });
  }
  return list;
}

function buildHostSharesWithStatus() {
  return state.hostShares.map((share) => ({
    ...share,
    exists: fs.existsSync(share.rootPath),
  }));
}

const githubTokenProvider: TokenProvider = {
  getSavedToken: () => state.security.githubToken,
};

async function buildSnapshot(
  authenticated: boolean,
  isHostClient: boolean
): Promise<WorkspaceSnapshot> {
  const networkInterfaces = isHostClient ? await getLanInterfaces(PORT) : [];
  return {
    files: state.files,
    hostShares: buildHostSharesWithStatus(),
    devices: isHostClient ? buildConnectedDevices() : [],
    printers: buildAllPrinters(),
    printJobs: state.printJobs,
    networkInterfaces,
    hostPlatform: process.platform,
    hostHostname: HOST_HOSTNAME,
    osSpoolerAvailable,
    osSpoolerMessage,
    isHostClient,
    ownerName: SYSTEM_OWNER,
    security: getSecurityStatus(authenticated, isHostClient),
    updateStatus: isHostClient ? getCurrentUpdateStatus(githubTokenProvider) : undefined,
  };
}

function safeWsSend(ws: WebSocket, encoded: string): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(encoded, (err) => {
      if (err) {
        // Ignore transient write errors on closing sockets
      }
    });
  } catch {
    // Ignore synchronous socket write errors
  }
}

function broadcast(msg: WsServerMessage): void {
  const hostOnly = msg.type === 'devices:updated' || msg.type === 'update:status';
  const encoded = JSON.stringify(msg);
  for (const s of sessions.values()) {
    if (!s.authenticated) continue;
    if (hostOnly && !s.isHostClient) continue;
    safeWsSend(s.ws, encoded);
  }
}

function broadcastSecurityUpdated(): void {
  for (const s of sessions.values()) {
    if (!s.authenticated) continue;
    safeWsSend(
      s.ws,
      JSON.stringify({
        type: 'security:updated',
        security: getSecurityStatus(true, s.isHostClient),
      } satisfies WsServerMessage)
    );
  }
}

function updateAndBroadcastJob(job: PrintJob): void {
  job.updatedAt = new Date().toISOString();
  const idx = state.printJobs.findIndex((j) => j.id === job.id);
  if (idx >= 0) {
    state.printJobs[idx] = job;
  } else {
    state.printJobs.unshift(job);
    state.printJobs = state.printJobs.slice(0, 150);
  }
  saveState(state);
  broadcast({ type: 'print:updated', job });
}

async function refreshPrinters(): Promise<void> {
  const osResult = await discoverOsPrinters();
  cachedOsPrinters = osResult.printers;
  osSpoolerAvailable = osResult.available;
  osSpoolerMessage = osResult.message;

  await Promise.all(
    state.networkPrinters.map(async (printer) => {
      if (printer.sourceType === 'virtual-test') {
        printer.status = 'ready';
        return;
      }
      if (printer.ipAddress && printer.port) {
        const reachable = await probeTcpEndpoint(printer.ipAddress, printer.port);
        printer.status = reachable ? 'ready' : 'offline';
      }
    })
  );
}

async function startServer(): Promise<void> {
  await refreshPrinters();

  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const requireAuth: express.RequestHandler = (req, res, next) => {
    if (!isRequestAuthenticated(req)) {
      res.status(401).json({ error: 'LAN access PIN required.' });
      return;
    }
    next();
  };

  const requireHostOrigin: express.RequestHandler = (req, res, next) => {
    if (!isRequestFromHost(req)) {
      res.status(403).json({
        error:
          'Host-only control. Open DragonGroup LocalBridge LAN on the main host machine to access this page.',
      });
      return;
    }
    next();
  };

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hostname: HOST_HOSTNAME, port: PORT });
  });

  // Security & PIN endpoints
  app.get('/api/security/status', (req, res) => {
    res.json(getSecurityStatus(isRequestAuthenticated(req), isRequestFromHost(req)));
  });

  app.post('/api/security/unlock', (req, res) => {
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!verifyPin(pin, state.security)) {
      res.status(403).json({ error: 'Incorrect LAN access PIN.' });
      return;
    }
    const token = issueSessionToken('lan-client');
    res.json({
      token,
      security: getSecurityStatus(true, isRequestFromHost(req)),
    });
  });

  app.post('/api/security/pin', requireAuth, requireHostOrigin, (req, res) => {
    if (getEnvPin().length > 0) {
      res.status(400).json({
        error: 'LAN_ACCESS_PIN is locked by server environment configuration.',
      });
      return;
    }
    const enabled = Boolean(req.body?.enabled);
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';

    if (enabled) {
      if (pin.length < 4 || pin.length > 32) {
        res.status(400).json({ error: 'PIN must be between 4 and 32 characters.' });
        return;
      }
      const { salt, hash } = hashPin(pin);
      state.security.pinEnabled = true;
      state.security.pinSalt = salt;
      state.security.pinHash = hash;
      saveState(state);
      revokeAllSessions();
      const freshToken = issueSessionToken('lan-client');
      broadcastSecurityUpdated();
      res.json({
        token: freshToken,
        security: getSecurityStatus(true, true),
      });
      return;
    }

    state.security.pinEnabled = false;
    state.security.pinSalt = '';
    state.security.pinHash = '';
    saveState(state);
    revokeAllSessions();
    broadcastSecurityUpdated();
    res.json({
      token: '',
      security: getSecurityStatus(true, true),
    });
  });

  app.post('/api/security/settings', requireAuth, requireHostOrigin, (req, res) => {
    const hostDisplayName =
      typeof req.body?.hostDisplayName === 'string'
        ? req.body.hostDisplayName.trim().slice(0, 64)
        : '';
    const maxFileSizeMb = Number(req.body?.maxFileSizeMb);

    if (hostDisplayName) {
      state.security.hostDisplayName = hostDisplayName;
    }
    if (Number.isFinite(maxFileSizeMb) && maxFileSizeMb >= 10 && maxFileSizeMb <= 10240) {
      state.security.maxFileSizeMb = Math.round(maxFileSizeMb);
    }
    saveState(state);
    const status = getSecurityStatus(true, true);
    broadcastSecurityUpdated();
    res.json(status);
  });

  // Workspace snapshot
  app.get('/api/workspace', requireAuth, async (req, res) => {
    const snapshot = await buildSnapshot(true, isRequestFromHost(req));
    res.json(snapshot);
  });

  // File upload (any file type, streamed directly to VAULT_DIR)
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(VAULT_DIR, { recursive: true });
      cb(null, VAULT_DIR);
    },
    filename: (_req, file, cb) => {
      const id = crypto.randomUUID();
      const safeName = sanitizeFilename(file.originalname);
      cb(null, `${id}__${safeName}`);
    },
  });

  app.post('/api/files', requireAuth, (req, res) => {
    const maxBytes = state.security.maxFileSizeMb * 1024 * 1024;
    const upload = multer({
      storage,
      limits: { fileSize: maxBytes, files: 20 },
    }).array('files', 20);

    upload(req, res, async (err) => {
      if (err) {
        res.status(400).json({
          error:
            err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
              ? `File exceeds ${state.security.maxFileSizeMb} MB limit.`
              : err.message || 'Upload failed.',
        });
        return;
      }

      const uploadedFiles = (req.files as Express.Multer.File[]) || [];
      if (uploadedFiles.length === 0) {
        res.status(400).json({ error: 'No files received.' });
        return;
      }

      const deviceName =
        typeof req.body?.deviceName === 'string' && req.body.deviceName.trim()
          ? req.body.deviceName.trim().slice(0, 64)
          : 'LAN Device';
      const clientIp = normalizeClientIp(req.ip);

      const created: SharedFile[] = [];
      for (const f of uploadedFiles) {
        const originalName = sanitizeFilename(f.originalname);
        const { extension, category } = classifyFile(originalName, f.mimetype);
        const checksumSha256 = await computeSha256(f.path);
        const record: SharedFile = {
          id: crypto.randomUUID(),
          originalName,
          storedName: path.basename(f.path),
          mimeType: f.mimetype || 'application/octet-stream',
          extension,
          category,
          sizeBytes: f.size,
          checksumSha256,
          uploadedByDevice: deviceName,
          uploadedByIp: clientIp,
          createdAt: new Date().toISOString(),
        };
        state.files.unshift(record);
        created.push(record);
        broadcast({ type: 'file:added', file: record });
      }

      saveState(state);
      res.status(201).json({ files: created });
    });
  });

  // Resumable chunked uploads up to 10 GB
  interface ChunkUploadSession {
    uploadId: string;
    fingerprint: string;
    originalName: string;
    mimeType: string;
    totalBytes: number;
    chunkSize: number;
    totalChunks: number;
    receivedChunks: Set<number>;
    stagingName: string;
    deviceName: string;
    clientIp: string;
    createdAt: number;
  }

  const uploadSessions = new Map<string, ChunkUploadSession>();

  app.post('/api/uploads/init', requireAuth, async (req, res) => {
    const rawName = typeof req.body?.fileName === 'string' ? req.body.fileName : '';
    const originalName = sanitizeFilename(rawName);
    const mimeType =
      typeof req.body?.mimeType === 'string' && req.body.mimeType.trim()
        ? req.body.mimeType.trim().slice(0, 128)
        : 'application/octet-stream';
    const totalBytes = Number(req.body?.totalBytes);
    const requestedChunk = Number(req.body?.chunkSize) || 16 * 1024 * 1024;
    const chunkSize = Math.max(1024 * 1024, Math.min(32 * 1024 * 1024, requestedChunk));
    const fingerprint =
      typeof req.body?.fingerprint === 'string' ? req.body.fingerprint.slice(0, 256) : '';
    const deviceName =
      typeof req.body?.deviceName === 'string' && req.body.deviceName.trim()
        ? req.body.deviceName.trim().slice(0, 64)
        : 'LAN Device';

    const maxBytes = state.security.maxFileSizeMb * 1024 * 1024;
    if (!Number.isFinite(totalBytes) || totalBytes < 0 || totalBytes > maxBytes) {
      res.status(400).json({
        error: `File size must be between 0 B and ${state.security.maxFileSizeMb} MB.`,
      });
      return;
    }

    // Resume matching incomplete upload if present
    if (fingerprint) {
      for (const existing of uploadSessions.values()) {
        if (
          existing.fingerprint === fingerprint &&
          existing.totalBytes === totalBytes &&
          existing.originalName === originalName
        ) {
          res.json({
            uploadId: existing.uploadId,
            chunkSize: existing.chunkSize,
            totalChunks: existing.totalChunks,
            uploadedChunks: Array.from(existing.receivedChunks).sort((a, b) => a - b),
            resumed: true,
          });
          return;
        }
      }
    }

    const uploadId = crypto.randomUUID();
    const totalChunks = totalBytes === 0 ? 1 : Math.ceil(totalBytes / chunkSize);
    const stagingName = `${uploadId}__${originalName}`;
    const stagingPath = resolveStagingPath(stagingName);
    await fs.promises.writeFile(stagingPath, Buffer.alloc(0));

    const session: ChunkUploadSession = {
      uploadId,
      fingerprint,
      originalName,
      mimeType,
      totalBytes,
      chunkSize,
      totalChunks,
      receivedChunks: new Set<number>(),
      stagingName,
      deviceName,
      clientIp: normalizeClientIp(req.ip),
      createdAt: Date.now(),
    };
    uploadSessions.set(uploadId, session);

    res.status(201).json({
      uploadId,
      chunkSize,
      totalChunks,
      uploadedChunks: [],
      resumed: false,
    });
  });

  app.put(
    '/api/uploads/:uploadId/chunk',
    requireAuth,
    express.raw({ type: 'application/octet-stream', limit: '34mb' }),
    async (req, res) => {
      const session = uploadSessions.get(req.params.uploadId);
      if (!session) {
        res.status(404).json({ error: 'Upload session not found or expired.' });
        return;
      }
      const index = Number(req.query.index);
      if (!Number.isInteger(index) || index < 0 || index >= session.totalChunks) {
        res.status(400).json({ error: 'Invalid chunk index.' });
        return;
      }

      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buf.length > session.chunkSize + 1024) {
        res.status(400).json({ error: 'Chunk exceeds negotiated chunk size.' });
        return;
      }

      const stagingPath = resolveStagingPath(session.stagingName);
      const offset = index * session.chunkSize;
      const handle = await fs.promises.open(stagingPath, 'r+');
      try {
        await handle.write(buf, 0, buf.length, offset);
      } finally {
        await handle.close();
      }
      session.receivedChunks.add(index);

      res.json({
        ok: true,
        index,
        receivedCount: session.receivedChunks.size,
      });
    }
  );

  app.post('/api/uploads/:uploadId/complete', requireAuth, async (req, res) => {
    const session = uploadSessions.get(req.params.uploadId);
    if (!session) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }

    if (session.receivedChunks.size < session.totalChunks) {
      res.status(400).json({
        error: `Upload incomplete (${session.receivedChunks.size}/${session.totalChunks} chunks received).`,
      });
      return;
    }

    const stagingPath = resolveStagingPath(session.stagingName);
    const stat = await fs.promises.stat(stagingPath);
    if (stat.size !== session.totalBytes) {
      res.status(400).json({
        error: `Assembled file size (${stat.size}) does not match expected size (${session.totalBytes}).`,
      });
      return;
    }

    const storedName = `${crypto.randomUUID()}__${session.originalName}`;
    const vaultPath = resolveVaultPath(storedName);
    try {
      await fs.promises.rename(stagingPath, vaultPath);
    } catch {
      await fs.promises.copyFile(stagingPath, vaultPath);
      await fs.promises.unlink(stagingPath).catch(() => {});
    }

    const checksumSha256 = await computeSha256(vaultPath);
    const { extension, category } = classifyFile(session.originalName, session.mimeType);

    const record: SharedFile = {
      id: crypto.randomUUID(),
      originalName: session.originalName,
      storedName,
      mimeType: session.mimeType,
      extension,
      category,
      sizeBytes: stat.size,
      checksumSha256,
      uploadedByDevice: session.deviceName,
      uploadedByIp: session.clientIp,
      createdAt: new Date().toISOString(),
    };

    uploadSessions.delete(session.uploadId);
    state.files.unshift(record);
    saveState(state);
    broadcast({ type: 'file:added', file: record });
    res.status(201).json({ file: record });
  });

  app.delete('/api/uploads/:uploadId', requireAuth, async (req, res) => {
    const session = uploadSessions.get(req.params.uploadId);
    if (session) {
      uploadSessions.delete(session.uploadId);
      try {
        const stagingPath = resolveStagingPath(session.stagingName);
        await fs.promises.unlink(stagingPath).catch(() => {});
      } catch {
        // ignore
      }
    }
    res.json({ ok: true });
  });

  // One-time download ticket for large streaming downloads / Print Bridge downloads
  app.post('/api/files/:id/download-ticket', requireAuth, (req, res) => {
    const file = state.files.find((f) => f.id === req.params.id);
    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    const ticket = issueDownloadTicket(file.id);
    res.json({ ticket });
  });

  // File download / inline preview
  app.get('/api/files/:id/download', (req, res) => {
    const fileId = req.params.id;
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    const authed =
      isRequestAuthenticated(req) ||
      (ticket.length > 0 && consumeDownloadTicket(ticket, fileId));

    if (!authed) {
      res.status(401).json({ error: 'Unauthorized file access.' });
      return;
    }

    const file = state.files.find((f) => f.id === fileId);
    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    let resolved: string;
    try {
      resolved = resolveVaultPath(file.storedName);
    } catch {
      res.status(400).json({ error: 'Invalid file reference.' });
      return;
    }

    if (!fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Stored file no longer exists on disk.' });
      return;
    }

    const inline = req.query.inline === '1';
    const encodedName = encodeURIComponent(file.originalName);
    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${file.originalName.replace(/"/g, '')}"; filename*=UTF-8''${encodedName}`
    );
    res.sendFile(resolved);
  });

  app.delete('/api/files/:id', requireAuth, async (req, res) => {
    const idx = state.files.findIndex((f) => f.id === req.params.id);
    if (idx < 0) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    const [removed] = state.files.splice(idx, 1);
    saveState(state);
    try {
      const target = resolveVaultPath(removed.storedName);
      await fs.promises.unlink(target).catch(() => {});
    } catch {
      // ignore invalid path cleanup
    }
    broadcast({ type: 'file:deleted', fileId: removed.id });
    res.json({ ok: true });
  });

  // Zero-copy host folder sharing (host manages links; all LAN clients have read-only browse/download/print)
  app.get('/api/host-fs/browse', requireAuth, requireHostOrigin, async (req, res) => {
    const requestedPath = typeof req.query.path === 'string' ? req.query.path : undefined;
    try {
      const result = await browseHostFilesystem(requestedPath);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to inspect host folder.',
      });
    }
  });

  app.post('/api/host-shares', requireAuth, requireHostOrigin, async (req, res) => {
    const folderPath = typeof req.body?.path === 'string' ? req.body.path : '';
    const customLabel = typeof req.body?.label === 'string' ? req.body.label : undefined;
    const deviceName =
      typeof req.body?.deviceName === 'string' && req.body.deviceName.trim()
        ? req.body.deviceName.trim()
        : HOST_HOSTNAME;

    try {
      const share = await createHostShareRecord(folderPath, customLabel, deviceName);
      const existing = state.hostShares.find((s) => s.rootPath === share.rootPath);
      if (existing) {
        if (customLabel && customLabel.trim()) {
          existing.label = customLabel.trim().slice(0, 80);
          saveState(state);
          const list = buildHostSharesWithStatus();
          broadcast({ type: 'host-shares:updated', hostShares: list });
        }
        res.status(200).json({ share: existing, hostShares: buildHostSharesWithStatus() });
        return;
      }

      state.hostShares.unshift(share);
      saveState(state);
      const list = buildHostSharesWithStatus();
      broadcast({ type: 'host-shares:updated', hostShares: list });
      res.status(201).json({ share, hostShares: list });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not link host folder.',
      });
    }
  });

  app.delete('/api/host-shares/:id', requireAuth, requireHostOrigin, (req, res) => {
    const idx = state.hostShares.findIndex((s) => s.id === req.params.id);
    if (idx < 0) {
      res.status(404).json({ error: 'Shared host folder not found.' });
      return;
    }
    // Unlink registry entry only — never delete files on the host disk
    state.hostShares.splice(idx, 1);
    saveState(state);
    const list = buildHostSharesWithStatus();
    broadcast({ type: 'host-shares:updated', hostShares: list });
    res.json({ ok: true, hostShares: list });
  });

  app.get('/api/host-shares/:id/browse', requireAuth, async (req, res) => {
    const share = state.hostShares.find((s) => s.id === req.params.id);
    if (!share) {
      res.status(404).json({ error: 'Shared host folder not found.' });
      return;
    }
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    try {
      const result = await listHostShareContents(share, relPath);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not browse host folder.',
      });
    }
  });

  app.post('/api/host-shares/:id/download-ticket', requireAuth, async (req, res) => {
    const share = state.hostShares.find((s) => s.id === req.params.id);
    if (!share) {
      res.status(404).json({ error: 'Shared host folder not found.' });
      return;
    }
    const rawPath = typeof req.body?.path === 'string' ? req.body.path : '';
    try {
      const { cleanRelativePath } = await resolveHostShareTarget(share, rawPath, 'file');
      const ticket = issueHostFileTicket(share.id, cleanRelativePath);
      res.json({ ticket });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid host file selection.',
      });
    }
  });

  app.get('/api/host-shares/:id/download', async (req, res) => {
    const share = state.hostShares.find((s) => s.id === req.params.id);
    if (!share) {
      res.status(404).json({ error: 'Shared host folder not found.' });
      return;
    }

    const rawRelPath = typeof req.query.path === 'string' ? req.query.path : '';
    let cleanRelPath = '';
    try {
      cleanRelPath = normalizeRelativePath(rawRelPath);
    } catch {
      res.status(400).json({ error: 'Invalid file path.' });
      return;
    }

    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    const authed =
      isRequestAuthenticated(req) ||
      (ticket.length > 0 && consumeHostFileTicket(ticket, share.id, cleanRelPath));

    if (!authed) {
      res.status(401).json({ error: 'Unauthorized host file access.' });
      return;
    }

    try {
      const { targetReal } = await resolveHostShareTarget(share, cleanRelPath, 'file');
      const fileName = path.basename(targetReal);
      const inline = req.query.inline === '1';
      const encodedName = encodeURIComponent(fileName);
      res.setHeader('Content-Type', guessMimeType(fileName));
      res.setHeader(
        'Content-Disposition',
        `${inline ? 'inline' : 'attachment'}; filename="${fileName.replace(/"/g, '')}"; filename*=UTF-8''${encodedName}`
      );
      res.sendFile(targetReal);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Host file not found.',
      });
    }
  });

  // Printers endpoints
  app.post('/api/printers/rescan', requireAuth, async (_req, res) => {
    await refreshPrinters();
    const printers = buildAllPrinters();
    broadcast({ type: 'printers:updated', printers });
    res.json({
      printers,
      osSpoolerAvailable,
      osSpoolerMessage,
    });
  });

  app.post('/api/printers/network', requireAuth, async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
    const sourceType = req.body?.sourceType;

    if (!name) {
      res.status(400).json({ error: 'Printer name is required.' });
      return;
    }

    if (sourceType === 'virtual-test') {
      const printer: PrinterTarget = {
        id: `virtual:${crypto.randomUUID()}`,
        name,
        sourceType: 'virtual-test',
        hostMachineName: HOST_HOSTNAME,
        driverDetail: 'Virtual Test Queue · Dry-Run Target',
        status: 'ready',
        capabilities: { duplex: true, color: true, maxCopies: 99 },
      };
      state.networkPrinters.push(printer);
      saveState(state);
      const printers = buildAllPrinters();
      broadcast({ type: 'printers:updated', printers });
      res.status(201).json({ printer, printers });
      return;
    }

    if (sourceType !== 'network-raw-9100' && sourceType !== 'network-ipp') {
      res.status(400).json({ error: 'Unsupported network printer type.' });
      return;
    }

    const ipAddress =
      typeof req.body?.ipAddress === 'string' ? req.body.ipAddress.trim() : '';
    const defaultPort = sourceType === 'network-ipp' ? 631 : 9100;
    const port = Number(req.body?.port) || defaultPort;
    const ippPath =
      typeof req.body?.ippPath === 'string' && req.body.ippPath.trim().startsWith('/')
        ? req.body.ippPath.trim()
        : '/ipp/print';

    if (!isValidLanHost(ipAddress) || port < 1 || port > 65535) {
      res.status(400).json({ error: 'Enter a valid LAN IP/hostname and port.' });
      return;
    }

    const reachable = await probeTcpEndpoint(ipAddress, port);
    const printer: PrinterTarget = {
      id: `net:${crypto.randomUUID()}`,
      name,
      sourceType,
      hostMachineName: 'LAN Network',
      ipAddress,
      port,
      ippPath: sourceType === 'network-ipp' ? ippPath : undefined,
      driverDetail:
        sourceType === 'network-ipp'
          ? `IPP · ipp://${ipAddress}:${port}${ippPath}`
          : `Raw TCP · ${ipAddress}:${port}`,
      status: reachable ? 'ready' : 'offline',
      capabilities: {
        duplex: Boolean(req.body?.duplex ?? true),
        color: Boolean(req.body?.color ?? true),
        maxCopies: 99,
      },
    };

    state.networkPrinters.push(printer);
    saveState(state);
    const printers = buildAllPrinters();
    broadcast({ type: 'printers:updated', printers });
    res.status(201).json({ printer, printers });
  });

  app.post('/api/printers/:id/probe', requireAuth, async (req, res) => {
    const printer = state.networkPrinters.find((p) => p.id === req.params.id);
    if (!printer) {
      res.status(404).json({ error: 'Network printer not found.' });
      return;
    }
    if (printer.ipAddress && printer.port) {
      const reachable = await probeTcpEndpoint(printer.ipAddress, printer.port);
      printer.status = reachable ? 'ready' : 'offline';
      saveState(state);
      broadcast({ type: 'printers:updated', printers: buildAllPrinters() });
    }
    res.json({ printer });
  });

  app.delete('/api/printers/:id', requireAuth, (req, res) => {
    const idx = state.networkPrinters.findIndex((p) => p.id === req.params.id);
    if (idx < 0) {
      res.status(404).json({ error: 'Printer not found or is auto-discovered.' });
      return;
    }
    state.networkPrinters.splice(idx, 1);
    saveState(state);
    const printers = buildAllPrinters();
    broadcast({ type: 'printers:updated', printers });
    res.json({ printers });
  });

  // Print jobs (supports both Shared Vault files and Zero-Copy Host Folder files)
  app.post('/api/print-jobs', requireAuth, async (req, res) => {
    const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId : '';
    const hostShareId =
      typeof req.body?.hostShareId === 'string' ? req.body.hostShareId : '';
    const hostRelativePath =
      typeof req.body?.hostRelativePath === 'string' ? req.body.hostRelativePath : '';
    const printerId = typeof req.body?.printerId === 'string' ? req.body.printerId : '';
    const submittedBy =
      typeof req.body?.submittedBy === 'string' && req.body.submittedBy.trim()
        ? req.body.submittedBy.trim().slice(0, 64)
        : 'LAN User';

    const printer = buildAllPrinters().find((p) => p.id === printerId);
    if (!printer) {
      res.status(404).json({ error: 'Selected printer is not available.' });
      return;
    }

    let jobFileId = '';
    let jobFileName = '';
    let jobFileSize = 0;
    let filePath = '';
    let hostOrigin: { shareId: string; relativePath: string } | null = null;

    if (hostShareId && hostRelativePath) {
      const share = state.hostShares.find((s) => s.id === hostShareId);
      if (!share) {
        res.status(404).json({ error: 'Shared host folder not found.' });
        return;
      }
      try {
        const resolved = await resolveHostShareTarget(share, hostRelativePath, 'file');
        filePath = resolved.targetReal;
        jobFileName = path.basename(resolved.targetReal);
        jobFileSize = resolved.stat.size;
        jobFileId = `host:${share.id}:${resolved.cleanRelativePath}`;
        hostOrigin = { shareId: share.id, relativePath: resolved.cleanRelativePath };
      } catch (err) {
        res.status(404).json({
          error: err instanceof Error ? err.message : 'Host file not found.',
        });
        return;
      }
    } else {
      const file = state.files.find((f) => f.id === fileId);
      if (!file) {
        res.status(404).json({ error: 'File not found in shared vault.' });
        return;
      }
      try {
        filePath = resolveVaultPath(file.storedName);
      } catch {
        res.status(400).json({ error: 'Invalid stored file path.' });
        return;
      }
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'File missing on disk.' });
        return;
      }
      jobFileId = file.id;
      jobFileName = file.originalName;
      jobFileSize = file.sizeBytes;
    }

    const copies = Math.max(1, Math.min(99, Number(req.body?.copies) || 1));
    const orientation = req.body?.orientation === 'landscape' ? 'landscape' : 'portrait';
    const duplex =
      req.body?.duplex === 'long-edge' || req.body?.duplex === 'short-edge'
        ? req.body.duplex
        : 'simplex';
    const colorMode = req.body?.colorMode === 'monochrome' ? 'monochrome' : 'color';

    const now = new Date().toISOString();
    const job: PrintJob = {
      id: crypto.randomUUID(),
      fileId: jobFileId,
      fileName: jobFileName,
      fileSizeBytes: jobFileSize,
      printerId: printer.id,
      printerName: printer.name,
      printerSourceType: printer.sourceType,
      submittedBy,
      copies,
      orientation,
      duplex,
      colorMode,
      status: 'queued',
      statusDetail: 'Queued for spooling...',
      createdAt: now,
      updatedAt: now,
    };

    updateAndBroadcastJob(job);
    res.status(201).json({ job });

    // Dispatch asynchronously
    setImmediate(async () => {
      try {
        job.status = 'spooling';
        job.statusDetail = `Dispatching to ${printer.name}...`;
        updateAndBroadcastJob(job);

        if (printer.sourceType === 'host-os-driver') {
          const detail = await dispatchHostOsPrint(printer, filePath, job);
          job.status = 'completed';
          job.statusDetail = detail;
          updateAndBroadcastJob(job);
          return;
        }

        if (printer.sourceType === 'network-raw-9100') {
          const detail = await dispatchRaw9100Print(printer, filePath, job);
          job.status = 'completed';
          job.statusDetail = detail;
          updateAndBroadcastJob(job);
          return;
        }

        if (printer.sourceType === 'network-ipp') {
          const detail = await dispatchIppPrint(printer, filePath, job);
          job.status = 'completed';
          job.statusDetail = detail;
          updateAndBroadcastJob(job);
          return;
        }

        if (printer.sourceType === 'virtual-test') {
          await new Promise((r) => setTimeout(r, 850));
          job.status = 'completed';
          job.statusDetail = `Simulated dry-run print (${copies}x, ${orientation}) completed.`;
          updateAndBroadcastJob(job);
          return;
        }

        if (printer.sourceType === 'remote-agent-driver') {
          const agent = printer.agentClientId
            ? sessions.get(printer.agentClientId)
            : undefined;
          if (!agent || agent.ws.readyState !== WebSocket.OPEN) {
            job.status = 'failed';
            job.statusDetail = 'Remote workstation Print Bridge is offline.';
            updateAndBroadcastJob(job);
            return;
          }

          let downloadPath = '';
          if (hostOrigin) {
            const ticket = issueHostFileTicket(
              hostOrigin.shareId,
              hostOrigin.relativePath
            );
            downloadPath = `/api/host-shares/${encodeURIComponent(hostOrigin.shareId)}/download?path=${encodeURIComponent(hostOrigin.relativePath)}&ticket=${ticket}`;
          } else {
            const ticket = issueDownloadTicket(jobFileId);
            downloadPath = `/api/files/${jobFileId}/download?ticket=${ticket}`;
          }

          safeWsSend(
            agent.ws,
            JSON.stringify({
              type: 'bridge:print_job',
              jobId: job.id,
              fileId: jobFileId,
              fileName: jobFileName,
              downloadPath,
              osDriverName: printer.osDriverName || printer.name,
              copies: job.copies,
              orientation: job.orientation,
              duplex: job.duplex,
            })
          );
          job.statusDetail = `Sent to workstation ${agent.deviceName} for driver spooling...`;
          updateAndBroadcastJob(job);
        }
      } catch (err) {
        job.status = 'failed';
        job.statusDetail =
          err instanceof Error ? err.message : 'Print dispatch failed.';
        updateAndBroadcastJob(job);
      }
    });
  });

  // Remote Workstation Print Bridge script download & pairing token
  app.get('/api/agent/script', requireAuth, (req, res) => {
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers.host || `localhost:${PORT}`;
    const script = generatePrintAgentScript(`${protocol}://${host}`);
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="localbridge-print-agent.mjs"'
    );
    res.send(script);
  });

  app.post('/api/agent/token', requireAuth, (_req, res) => {
    const token = issueAgentPairingToken();
    res.json({ token });
  });

  // One-click OS installers and User Guide documentation
  const INSTALLER_MAP: Record<string, { file: string; downloadName: string }> = {
    linux: { file: 'install-linux.sh', downloadName: 'install-linux.sh' },
    macos: { file: 'install-macos.command', downloadName: 'install-macos.command' },
    windows: { file: 'install-windows.bat', downloadName: 'install-windows.bat' },
  };

  app.get('/api/installers/:os', requireAuth, requireHostOrigin, (req, res) => {
    const entry = INSTALLER_MAP[req.params.os];
    if (!entry) {
      res.status(404).json({ error: 'Unknown OS installer target.' });
      return;
    }
    const installersDir = path.resolve(process.cwd(), 'installers');
    const resolved = path.resolve(installersDir, entry.file);
    if (!resolved.startsWith(installersDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Installer file not found on host.' });
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${entry.downloadName}"`
    );
    res.sendFile(resolved);
  });

  app.get('/api/docs/guide', requireAuth, requireHostOrigin, (req, res) => {
    const guidePath = path.resolve(process.cwd(), 'USER_GUIDE.md');
    if (!fs.existsSync(guidePath)) {
      res.status(404).json({ error: 'User guide document not found.' });
      return;
    }
    if (req.query.download === '1') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="USER_GUIDE.md"');
    } else {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    }
    res.sendFile(guidePath);
  });

  function resolvePrebuiltAndroidApk(): string | null {
    const candidates = [
      path.resolve(process.cwd(), 'flutter_app', 'DragonGroup-LocalBridge-LAN.apk'),
      path.resolve(
        process.cwd(),
        'flutter_app',
        'build',
        'app',
        'outputs',
        'flutter-apk',
        'app-release.apk'
      ),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    return null;
  }

  app.get('/api/mobile-app/status', requireAuth, (_req, res) => {
    const flutterDir = path.resolve(process.cwd(), 'flutter_app');
    const apkPath = resolvePrebuiltAndroidApk();
    res.json({
      hasSourceBundle: fs.existsSync(flutterDir),
      apkReady: Boolean(apkPath),
      apkSizeBytes: apkPath ? fs.statSync(apkPath).size : 0,
      apkFilename: 'DragonGroup-LocalBridge-LAN.apk',
      bundleFilename: 'DragonGroup-LocalBridge-Android.zip',
    });
  });

  app.get('/api/mobile-app/apk', requireAuth, (_req, res) => {
    const apkPath = resolvePrebuiltAndroidApk();
    if (!apkPath) {
      res.status(404).json({
        error:
          'Prebuilt APK not found on this host yet. Download the Android App bundle and run build-android-apk.bat / build-android-apk.sh (or install the Instant App directly from your phone browser).',
      });
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="DragonGroup-LocalBridge-LAN.apk"'
    );
    res.sendFile(apkPath);
  });

  app.get('/api/mobile-app/download', requireAuth, (_req, res) => {
    const flutterDir = path.resolve(process.cwd(), 'flutter_app');
    if (!fs.existsSync(flutterDir)) {
      res.status(404).json({ error: 'Flutter Android project folder not found on host.' });
      return;
    }
    const zipBuffer = buildZipFromDirectory(flutterDir, 'DragonGroup-LocalBridge-Android');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="DragonGroup-LocalBridge-Android.zip"'
    );
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.send(zipBuffer);
  });

  const broadcastUpdateStatus = (status: AppUpdateStatus) => {
    broadcast({ type: 'update:status', status });
  };

  let httpServer: http.Server | null = null;
  let wss: WebSocketServer | null = null;
  let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  let updateCheckInterval: ReturnType<typeof setInterval> | null = null;

  // System update routes (Host-only + GitHub connected + LAN PIN guarded when enabled)
  app.get('/api/system/update-status', requireAuth, requireHostOrigin, (_req, res) => {
    res.json({ status: getCurrentUpdateStatus(githubTokenProvider) });
  });

  app.post('/api/system/check-update', requireAuth, requireHostOrigin, async (_req, res) => {
    const status = await checkForGitHubUpdates(broadcastUpdateStatus, githubTokenProvider);
    res.json({ status });
  });

  app.post('/api/system/github-token', requireAuth, requireHostOrigin, async (req, res) => {
    const envToken = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
    if (envToken) {
      res.status(400).json({
        error: 'GitHub token is managed by GITHUB_TOKEN environment variable on the host.',
      });
      return;
    }

    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (token.length > 512) {
      res.status(400).json({ error: 'Token is unexpectedly long.' });
      return;
    }

    state.security.githubToken = token || undefined;
    saveState(state);

    const status = await checkForGitHubUpdates(broadcastUpdateStatus, githubTokenProvider);
    res.json({ status });
  });

  app.post('/api/system/apply-update', requireAuth, requireHostOrigin, (_req, res) => {
    const current = getCurrentUpdateStatus(githubTokenProvider);
    if (!current.canAutoUpdate) {
      res.status(400).json({
        error:
          'Auto-update requires a git clone of the repository (.git folder not found in this directory).',
      });
      return;
    }
    if (
      current.state === 'pulling' ||
      current.state === 'installing' ||
      current.state === 'building' ||
      current.state === 'restarting'
    ) {
      res.status(409).json({ error: 'An update is already in progress.' });
      return;
    }

    res.status(202).json({ ok: true, status: current });

    void applyGitHubUpdate(
      broadcastUpdateStatus,
      async () => {
        if (heartbeatInterval) clearInterval(heartbeatInterval);
        if (updateCheckInterval) clearInterval(updateCheckInterval);
        for (const s of sessions.values()) {
          try {
            s.ws.close(1012, 'Server restarting after update');
          } catch {
            // ignore
          }
        }
        await new Promise<void>((resolve) => {
          const done = () => resolve();
          const timer = setTimeout(done, 1500);
          try {
            wss?.close();
            if (httpServer) {
              httpServer.close(() => {
                clearTimeout(timer);
                done();
              });
              if (typeof httpServer.closeAllConnections === 'function') {
                httpServer.closeAllConnections();
              }
            } else {
              clearTimeout(timer);
              done();
            }
          } catch {
            clearTimeout(timer);
            done();
          }
        });
      },
      githubTokenProvider
    ).catch((err) => {
      console.error('Auto-update error:', err);
    });
  });

  // Never fall through unmatched /api/* routes to SPA index.html
  app.all('/api/*', (_req, res) => {
    res.status(404).json({
      error:
        'API endpoint not found. Restart LocalBridge LAN on the host if you recently updated.',
    });
  });

  // Vite dev middleware or static production build
  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (isProd) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer = http.createServer(app);
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 120_000;
  wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  wss.on('error', (err) => {
    console.warn('WebSocket server warning:', err.message);
  });

  wss.on('connection', (ws, req) => {
    const clientId = crypto.randomUUID();
    const ipAddress = normalizeClientIp(req.socket.remoteAddress);
    const isHostClient = isLocalHostAddress(req.socket.remoteAddress, req.socket.localAddress);
    const now = new Date().toISOString();

    const session: WsSession = {
      clientId,
      ws,
      kind: 'browser',
      authenticated: !isPinRequired(state.security),
      isHostClient,
      deviceName: `Device-${ipAddress.split('.').pop() || 'LAN'}`,
      osLabel: 'Browser',
      ipAddress,
      connectedAt: now,
      lastHeartbeatAt: now,
      isAlive: true,
      bridgedPrinters: [],
    };

    sessions.set(clientId, session);

    ws.on('error', (err) => {
      console.warn(
        `WebSocket client error (${session.deviceName} / ${ipAddress}):`,
        err.message
      );
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });

    ws.on('pong', () => {
      session.isAlive = true;
      session.lastHeartbeatAt = new Date().toISOString();
    });

    ws.on('message', async (raw) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }

      session.isAlive = true;
      session.lastHeartbeatAt = new Date().toISOString();

      const msgType = parsed.type;

      // Browser client hello
      if (msgType === 'hello') {
        const msg = parsed as unknown as WsClientMessage & { type: 'hello' };
        const pinReq = isPinRequired(state.security);
        const tokenOk = !pinReq || verifySessionToken(msg.token);
        session.authenticated = tokenOk;
        session.kind = 'browser';
        if (typeof msg.deviceName === 'string' && msg.deviceName.trim()) {
          session.deviceName = msg.deviceName.trim().slice(0, 48);
        }
        if (typeof msg.osLabel === 'string' && msg.osLabel.trim()) {
          session.osLabel = msg.osLabel.trim().slice(0, 32);
        }

        if (!tokenOk) {
          ws.send(
            JSON.stringify({
              type: 'error',
              message: 'Authentication required for LAN workspace.',
            } satisfies WsServerMessage)
          );
          return;
        }

        const snapshot = await buildSnapshot(true, session.isHostClient);
        ws.send(JSON.stringify({ type: 'snapshot', data: snapshot } satisfies WsServerMessage));
        broadcast({ type: 'devices:updated', devices: buildConnectedDevices() });
        return;
      }

      // Print bridge agent hello
      if (msgType === 'bridge:hello') {
        const token = typeof parsed.token === 'string' ? parsed.token : undefined;
        if (!verifyAgentAuth(token, state.security)) {
          ws.send(
            JSON.stringify({
              type: 'error',
              message: 'Invalid or missing pairing token for Print Bridge.',
            } satisfies WsServerMessage)
          );
          ws.close();
          return;
        }

        session.authenticated = true;
        session.kind = 'print-bridge';
        session.deviceName =
          typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
            ? parsed.deviceName.trim().slice(0, 48)
            : `Bridge-${ipAddress}`;
        session.osLabel =
          typeof parsed.osLabel === 'string' && parsed.osLabel.trim()
            ? parsed.osLabel.trim().slice(0, 32)
            : 'Print Bridge';

        const incoming = Array.isArray(parsed.printers)
          ? (parsed.printers as AgentPrinterSpec[])
          : [];
        session.bridgedPrinters = incoming.map((p) => ({
          id: `agent:${clientId}:${p.osDriverName}`,
          name: `${p.name}`,
          sourceType: 'remote-agent-driver',
          hostMachineName: p.hostMachineName || session.deviceName,
          osDriverName: p.osDriverName,
          driverDetail: p.driverDetail || `Bridged from ${session.deviceName}`,
          agentClientId: clientId,
          status: p.status === 'offline' ? 'offline' : p.status === 'busy' ? 'busy' : 'ready',
          isDefault: Boolean(p.isDefault),
          capabilities: { duplex: true, color: true, maxCopies: 99 },
        }));

        broadcast({ type: 'devices:updated', devices: buildConnectedDevices() });
        broadcast({ type: 'printers:updated', printers: buildAllPrinters() });
        return;
      }

      if (!session.authenticated) return;

      if (msgType === 'ping') {
        const ts = typeof parsed.ts === 'number' ? parsed.ts : Date.now();
        ws.send(JSON.stringify({ type: 'pong', ts } satisfies WsServerMessage));
        return;
      }

      if (msgType === 'device:rename') {
        const nextName =
          typeof parsed.deviceName === 'string'
            ? parsed.deviceName.trim().slice(0, 48)
            : '';
        if (nextName) {
          session.deviceName = nextName;
          broadcast({ type: 'devices:updated', devices: buildConnectedDevices() });
        }
        return;
      }

      if (msgType === 'sync:request') {
        const snapshot = await buildSnapshot(true, session.isHostClient);
        ws.send(JSON.stringify({ type: 'snapshot', data: snapshot } satisfies WsServerMessage));
        return;
      }

      if (msgType === 'bridge:printers' && session.kind === 'print-bridge') {
        const incoming = Array.isArray(parsed.printers)
          ? (parsed.printers as AgentPrinterSpec[])
          : [];
        session.bridgedPrinters = incoming.map((p) => ({
          id: `agent:${clientId}:${p.osDriverName}`,
          name: `${p.name}`,
          sourceType: 'remote-agent-driver',
          hostMachineName: p.hostMachineName || session.deviceName,
          osDriverName: p.osDriverName,
          driverDetail: p.driverDetail || `Bridged from ${session.deviceName}`,
          agentClientId: clientId,
          status: p.status === 'offline' ? 'offline' : p.status === 'busy' ? 'busy' : 'ready',
          isDefault: Boolean(p.isDefault),
          capabilities: { duplex: true, color: true, maxCopies: 99 },
        }));
        broadcast({ type: 'printers:updated', printers: buildAllPrinters() });
        return;
      }

      if (msgType === 'bridge:job_status' && session.kind === 'print-bridge') {
        const jobId = typeof parsed.jobId === 'string' ? parsed.jobId : '';
        const job = state.printJobs.find((j) => j.id === jobId);
        if (job) {
          if (parsed.status === 'completed' || parsed.status === 'failed' || parsed.status === 'spooling') {
            job.status = parsed.status;
          }
          if (typeof parsed.detail === 'string') {
            job.statusDetail = parsed.detail.slice(0, 300);
          }
          updateAndBroadcastJob(job);
        }
      }
    });

    ws.on('close', () => {
      const wasBridge = session.kind === 'print-bridge';
      sessions.delete(clientId);
      if (session.authenticated) {
        broadcast({ type: 'devices:updated', devices: buildConnectedDevices() });
        if (wasBridge) {
          broadcast({ type: 'printers:updated', printers: buildAllPrinters() });
        }
      }
    });
  });

  // Keep-alive heartbeat every 15s to detect stale LAN sockets cleanly
  heartbeatInterval = setInterval(() => {
    for (const [id, session] of sessions.entries()) {
      if (!session.isAlive) {
        try {
          session.ws.terminate();
        } catch {
          // ignore
        }
        sessions.delete(id);
        continue;
      }
      session.isAlive = false;
      if (session.ws.readyState === WebSocket.OPEN) {
        try {
          session.ws.ping();
        } catch {
          // ignore
        }
      }
    }
  }, 15_000);

  // Automatic periodic GitHub update check (5s after boot, then every 15 minutes)
  const initialUpdateTimer = setTimeout(() => {
    void checkForGitHubUpdates(broadcastUpdateStatus, githubTokenProvider);
  }, 5_000);
  updateCheckInterval = setInterval(() => {
    void checkForGitHubUpdates(broadcastUpdateStatus, githubTokenProvider);
  }, 15 * 60_000);

  httpServer.on('close', () => {
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    clearTimeout(initialUpdateTimer);
    if (updateCheckInterval) clearInterval(updateCheckInterval);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`LocalBridge LAN listening on http://0.0.0.0:${PORT}`);
  });
}

process.on('uncaughtException', (err) => {
  console.error('Recovered from uncaught exception:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('Recovered from unhandled rejection:', reason);
});

startServer().catch((err) => {
  console.error('Failed to start LocalBridge LAN:', err);
  process.exit(1);
});
