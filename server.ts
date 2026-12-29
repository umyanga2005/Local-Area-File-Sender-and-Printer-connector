import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import multer from 'multer';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  AppUpdateStatus,
  ConnectedDevice,
  ConnectionDiagnosticsResult,
  DiagnosticsCheckItem,
  FallbackLanUrlInfo,
  HostFsPickerResult,
  HostShare,
  HostShareBrowseResult,
  PodBridgeStatusInfo,
  PrintJob,
  PrinterTarget,
  SecurityStatus,
  SharedFile,
  SharedTextItem,
  WorkspaceSnapshot,
  WsClientMessage,
  WsServerMessage,
} from './src/types.ts';
import {
  generatePrintAgentScript,
  generateWindowsAgentSetupScript,
} from './server/agentTemplate.ts';
import { MdnsServiceResponder } from './server/mdns.ts';
import {
  buildStaticIpScript,
  computeFixedIpStatus,
  getLanInterfaceCandidatesSync,
  getLanInterfaces,
  getPinnedDisplayInterfaces,
  inferGatewayFromIp,
  isLocalHostAddress,
  normalizeClientIp,
  type StaticIpScriptTarget,
} from './server/network.ts';
import { SYSTEM_OWNER } from './src/constants/branding.ts';
import { buildZipFromDirectory, buildZipFromFileList } from './server/zipBuilder.ts';
import {
  applyGitHubUpdate,
  checkForGitHubUpdates,
  fetchRemoteMobileApkFile,
  fetchRemoteWindowsAgentExeFile,
  getCurrentAppVersion,
  getCurrentUpdateStatus,
  resolveMobileApkUpdate,
  resolveWindowsAgentExeStatus,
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
  IPP_OP_CANCEL_JOB,
  IPP_OP_CREATE_JOB,
  IPP_OP_GET_JOBS,
  IPP_OP_GET_JOB_ATTRIBUTES,
  IPP_OP_GET_PRINTER_ATTRIBUTES,
  IPP_OP_PRINT_JOB,
  IPP_OP_SEND_DOCUMENT,
  IPP_OP_VALIDATE_JOB,
  RawTcp9100Manager,
  buildIppResponse,
  generateAllPrintersWindowsSetupScript,
  generatePrinterSetupScript,
  getDeterministicPrinterUuid,
  getIppIntAttr,
  getIppStringAttr,
  getStablePrinterKey,
  ippBool,
  ippInt32,
  ippRange,
  ippResolution,
  ippStr,
  parseIppRequest,
  writeSpoolPayloadFile,
  type IppOutputAttr,
} from './server/ippGateway.ts';
import {
  constantTimeEqualToken,
  consumeDownloadTicket,
  consumeHostFileTicket,
  consumeSpoolTicket,
  getEnvPin,
  hashPin,
  isPinRequired,
  issueAgentPairingToken,
  issueDownloadTicket,
  issueHostFileTicket,
  issueHostMediaToken,
  issueSessionToken,
  issueSpoolTicket,
  issueVaultMediaToken,
  revokeAllSessions,
  verifyAgentAuth,
  verifyHostMediaToken,
  verifyPin,
  verifySessionToken,
  verifyVaultMediaToken,
} from './server/security.ts';
import {
  UPDATES_DIR,
  VAULT_DIR,
  classifyFile,
  computeSha256,
  guessMimeType,
  loadState,
  resolveSpoolPath,
  resolveStagingPath,
  resolveVaultPath,
  sanitizeFilename,
  saveState,
} from './server/storage.ts';
import {
  startPodCloudBridge,
  type PodCloudBridgeHandle,
} from './server/podCloudBridge.ts';

dotenv.config();

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOST_HOSTNAME = os.hostname();
const state = loadState(HOST_HOSTNAME);
const PORT = Number(process.env.PORT) || state.security.fixedPort || 3000;
const EXPECTED_AGENT_PROTOCOL_VERSION = 2;
let activeBindHost = '0.0.0.0';
let activeBindWarning: string | undefined;
let ippPort631Active = false;
let reconcileBindModeFn: ((reason: string) => Promise<void>) | null = null;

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

interface AgentShareSpec {
  id?: string;
  label?: string;
  rootPath?: string;
  addedByDevice?: string;
  createdAt?: string;
  exists?: boolean;
  machineName?: string;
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
  bridgedShares: HostShare[];
  remoteBrowseEnabled: boolean;
  agentProtocolVersion?: number;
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
    autoSharePrinters: state.security.autoSharePrinters !== false,
    fixedLocalIp: state.security.fixedLocalIp,
    fixedPort: state.security.fixedPort,
    strictBindFixedIp: Boolean(state.security.strictBindFixedIp),
    fixedIpStatus: isHostClient
      ? computeFixedIpStatus(state.security, PORT, activeBindHost, activeBindWarning)
      : undefined,
  };
}

const rawGatewayManager = new RawTcp9100Manager();
const mdnsResponder = new MdnsServiceResponder();

function allocateNextRawPort(): number {
  const used = new Set<number>();
  for (const cfg of Object.values(state.printerGateways)) {
    if (cfg.rawPort) used.add(cfg.rawPort);
  }
  let candidate = 9101;
  while (used.has(candidate) && candidate < 65000) {
    candidate += 1;
  }
  return candidate;
}

function ensurePrinterGatewayConfig(printerKey: string) {
  let cfg = state.printerGateways[printerKey];
  let dirty = false;
  const autoShare = state.security.autoSharePrinters !== false;

  if (!cfg) {
    cfg = {
      token: crypto.randomBytes(12).toString('hex'),
      rawEnabled: autoShare,
      rawPort: autoShare ? allocateNextRawPort() : undefined,
      rawUserDisabled: false,
    };
    state.printerGateways[printerKey] = cfg;
    dirty = true;
  } else if (autoShare && !cfg.rawUserDisabled && (!cfg.rawEnabled || !cfg.rawPort)) {
    if (!cfg.rawPort) {
      cfg.rawPort = allocateNextRawPort();
    }
    cfg.rawEnabled = true;
    dirty = true;
  }

  if (dirty) {
    saveState(state);
  }
  return cfg;
}

function findActivePrintBridgeSession(
  hostMachineName?: string
): WsSession | undefined {
  const target = (hostMachineName || '').trim().toLowerCase();
  const bridges: WsSession[] = [];
  for (const s of sessions.values()) {
    if (s.kind === 'print-bridge' && s.authenticated) {
      bridges.push(s);
    }
  }
  if (bridges.length === 0) return undefined;
  if (target) {
    const exact = bridges.find(
      (b) => b.deviceName.trim().toLowerCase() === target
    );
    if (exact) return exact;
  }
  return undefined;
}

function buildAllPrintersRaw(): PrinterTarget[] {
  const remotePrinters: PrinterTarget[] = [];
  for (const s of sessions.values()) {
    if (s.kind === 'print-bridge' && s.authenticated) {
      remotePrinters.push(...s.bridgedPrinters);
    }
  }

  const seenKeys = new Set<string>();
  const combined: PrinterTarget[] = [];

  for (const p of [...cachedOsPrinters, ...remotePrinters]) {
    const key = getStablePrinterKey(p).toLowerCase();
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      combined.push(p);
    }
  }

  for (const p of state.networkPrinters) {
    if (p.sourceType === 'remote-agent-driver') {
      const matched = findActivePrintBridgeSession(p.hostMachineName);
      const hydrated: PrinterTarget = {
        ...p,
        agentClientId: matched?.clientId,
        status:
          matched && matched.ws.readyState === WebSocket.OPEN
            ? 'ready'
            : 'offline',
      };
      const key = getStablePrinterKey(hydrated).toLowerCase();
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        combined.push(hydrated);
      }
      continue;
    }

    if (p.sourceType === 'host-os-driver') {
      const hydrated: PrinterTarget = {
        ...p,
        status: osSpoolerAvailable ? 'ready' : 'offline',
      };
      const key = getStablePrinterKey(hydrated).toLowerCase();
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        combined.push(hydrated);
      }
      continue;
    }

    combined.push(p);
  }

  return combined;
}

function buildAllPrinters(): PrinterTarget[] {
  return buildAllPrintersRaw().map((printer) => {
    const printerKey = getStablePrinterKey(printer);
    const cfg = ensurePrinterGatewayConfig(printerKey);
    const rawStatus = rawGatewayManager.getStatus(printerKey);
    return {
      ...printer,
      gateway: {
        printerKey,
        token: cfg.token,
        ippPath: `/ipp/printers/${cfg.token}`,
        rawEnabled: cfg.rawEnabled,
        rawPort: cfg.rawPort,
        rawActive: rawStatus?.active ?? false,
        rawError: rawStatus?.error,
      },
    };
  });
}

function findPrinterByGatewayToken(
  token: string
): { printer: PrinterTarget; printerKey: string } | null {
  if (!token) return null;
  for (const printer of buildAllPrinters()) {
    if (printer.gateway && constantTimeEqualToken(token, printer.gateway.token)) {
      return { printer, printerKey: printer.gateway.printerKey };
    }
  }
  return null;
}

function buildConnectedDevices(): ConnectedDevice[] {
  const list: ConnectedDevice[] = [];
  for (const s of sessions.values()) {
    if (!s.authenticated) continue;
    const protocolVersion =
      s.kind === 'print-bridge' ? (s.agentProtocolVersion ?? 1) : undefined;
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
      protocolVersion,
      outdatedAgent:
        s.kind === 'print-bridge'
          ? (protocolVersion ?? 1) < EXPECTED_AGENT_PROTOCOL_VERSION
          : undefined,
    });
  }
  return list;
}

function normalizeShareRootKey(rawPath: string): string {
  const cleaned = (rawPath || '').trim().replace(/[\\/]+$/, '');
  return process.platform === 'win32' || /^[a-zA-Z]:/.test(cleaned)
    ? cleaned.toLowerCase()
    : cleaned;
}

function buildHostSharesWithStatus(): HostShare[] {
  const liveAgentShares: HostShare[] = [];
  for (const s of sessions.values()) {
    if (s.kind === 'print-bridge' && s.authenticated) {
      const protocolVersion = s.agentProtocolVersion ?? 1;
      const outdated = protocolVersion < EXPECTED_AGENT_PROTOCOL_VERSION;
      for (const share of s.bridgedShares) {
        liveAgentShares.push({
          ...share,
          agentClientId: s.clientId,
          machineName: share.machineName || s.deviceName,
          sourceKind: 'remote-agent',
          managedByAgent: true,
          agentProtocolVersion: protocolVersion,
          outdatedAgent: outdated,
        });
      }
    }
  }

  const seenRemoteKeys = new Set<string>();
  const combined: HostShare[] = [];

  for (const share of state.hostShares) {
    if (share.sourceKind === 'remote-agent') {
      const machineKey = (share.machineName || share.addedByDevice || '').trim().toLowerCase();
      const dedupKey = `${machineKey}|${normalizeShareRootKey(share.rootPath)}`;
      seenRemoteKeys.add(dedupKey);
      const matched = findActivePrintBridgeSession(share.machineName || share.addedByDevice);
      const protocolVersion = matched ? (matched.agentProtocolVersion ?? 1) : undefined;
      combined.push({
        ...share,
        sourceKind: 'remote-agent',
        machineName: share.machineName || share.addedByDevice,
        agentClientId: matched?.clientId,
        exists: Boolean(matched && matched.ws.readyState === WebSocket.OPEN),
        agentProtocolVersion: protocolVersion,
        outdatedAgent:
          typeof protocolVersion === 'number'
            ? protocolVersion < EXPECTED_AGENT_PROTOCOL_VERSION
            : undefined,
      });
    } else {
      combined.push({
        ...share,
        sourceKind: 'host',
        machineName: share.machineName || HOST_HOSTNAME,
        exists: fs.existsSync(share.rootPath),
      });
    }
  }

  for (const agentShare of liveAgentShares) {
    const machineKey = (agentShare.machineName || agentShare.addedByDevice || '').trim().toLowerCase();
    const dedupKey = `${machineKey}|${normalizeShareRootKey(agentShare.rootPath)}`;
    if (!seenRemoteKeys.has(dedupKey)) {
      seenRemoteKeys.add(dedupKey);
      combined.push(agentShare);
    }
  }

  return combined;
}

function findShareById(shareId: string): { share: HostShare; agent?: WsSession } | null {
  const all = buildHostSharesWithStatus();
  const share = all.find((s) => s.id === shareId);
  if (!share) return null;
  if (share.sourceKind === 'remote-agent') {
    const agent =
      (share.agentClientId ? sessions.get(share.agentClientId) : undefined) ||
      findActivePrintBridgeSession(share.machineName || share.addedByDevice);
    return { share, agent };
  }
  return { share };
}

async function syncMdnsServices(): Promise<void> {
  try {
    const allInterfaces = await getLanInterfaces(PORT, state.security.fixedLocalIp);
    const pinnedIp = state.security.fixedLocalIp?.trim();
    const pinnedMatch = pinnedIp
      ? allInterfaces.find((iface) => iface.address === pinnedIp)
      : undefined;
    const interfaces = pinnedMatch ? [pinnedMatch] : allInterfaces;
    mdnsResponder.sync({
      port: PORT,
      hostName: state.security.hostDisplayName || HOST_HOSTNAME,
      printers: buildAllPrinters(),
      interfaces,
      enabled: state.security.autoSharePrinters !== false,
    });
  } catch {
    // Non-fatal in sandboxed or headless environments
  }
}

const githubTokenProvider: TokenProvider = {
  getSavedToken: () => state.security.githubToken,
};

function stampVaultMediaToken(file: SharedFile): SharedFile {
  return {
    ...file,
    mediaToken: issueVaultMediaToken(file.id),
  };
}

function sendFileAllowDotfiles(
  res: express.Response,
  filePath: string,
  onError?: (err: Error) => void
): void {
  res.sendFile(filePath, { dotfiles: 'allow' }, (err) => {
    if (!err) return;
    if (onError) {
      onError(err);
      return;
    }
    if (!res.headersSent) {
      res.status(404).json({ error: 'Requested file could not be read on host.' });
    }
  });
}

function buildFallbackLanUrls(): FallbackLanUrlInfo[] {
  const pinnedIp = state.security.fixedLocalIp?.trim() || '';
  const candidates = getLanInterfaceCandidatesSync(pinnedIp || undefined);
  return candidates.map((c) => ({
    name: c.name,
    address: c.address,
    url: `http://${c.address}:${PORT}`,
    matchedPinned: Boolean(pinnedIp && c.address === pinnedIp),
  }));
}

function getPreferredLanUrl(): string {
  const pinnedIp = state.security.fixedLocalIp?.trim() || '';
  if (pinnedIp && net.isIPv4(pinnedIp)) {
    return `http://${pinnedIp}:${PORT}`;
  }
  const first = getLanInterfaceCandidatesSync()[0];
  if (first?.address) {
    return `http://${first.address}:${PORT}`;
  }
  return `http://127.0.0.1:${PORT}`;
}

function buildFirewallCommand(port: number): string {
  if (process.platform === 'win32') {
    return `netsh advfirewall firewall add rule name="DragonGroup LocalBridge (${port})" dir=in action=allow protocol=TCP localport=${port}`;
  }
  if (process.platform === 'darwin') {
    return `Allow DragonGroup LocalBridge LAN in System Settings -> Network -> Firewall (TCP port ${port})`;
  }
  return `sudo ufw allow ${port}/tcp`;
}

interface VerifiedWebRootResult {
  distDir: string | null;
  indexHtmlPath: string | null;
  isOverlay: boolean;
  overlayInvalidReason?: string;
  assetsCount: number;
  candidatesChecked: Array<{ dir: string; valid: boolean; reason?: string }>;
}

function inspectDistCandidate(
  dir: string,
  requireAssets = false
): { valid: boolean; assetsCount: number; reason?: string } {
  try {
    if (!dir || !fs.existsSync(dir)) {
      return { valid: false, assetsCount: 0, reason: 'directory does not exist' };
    }
    const indexPath = path.resolve(dir, 'index.html');
    if (!fs.existsSync(indexPath) || !fs.statSync(indexPath).isFile()) {
      return { valid: false, assetsCount: 0, reason: 'index.html missing' };
    }
    const html = fs.readFileSync(indexPath, 'utf8');
    if (html.length < 40 || !/<(html|!doctype|div)/i.test(html)) {
      return { valid: false, assetsCount: 0, reason: 'index.html invalid or empty' };
    }
    const assetsDir = path.resolve(dir, 'assets');
    const assetsCount =
      fs.existsSync(assetsDir) && fs.statSync(assetsDir).isDirectory()
        ? fs.readdirSync(assetsDir).length
        : 0;
    if (requireAssets && assetsCount === 0) {
      return { valid: false, assetsCount: 0, reason: 'assets/ directory missing or empty' };
    }
    return { valid: true, assetsCount };
  } catch (err) {
    return {
      valid: false,
      assetsCount: 0,
      reason: err instanceof Error ? err.message : 'unreadable directory',
    };
  }
}

function resolveVerifiedWebRoot(): VerifiedWebRootResult {
  const overlayDist = path.resolve(UPDATES_DIR, 'live-overlay', 'dist');
  const rawCandidates = [
    { dir: overlayDist, isOverlay: true },
    ...(process.env.LOCALBRIDGE_WEB_ROOT
      ? [{ dir: path.resolve(process.env.LOCALBRIDGE_WEB_ROOT), isOverlay: false }]
      : []),
    ...(process.env.LOCALBRIDGE_RESOURCES_DIR
      ? [
          {
            dir: path.resolve(process.env.LOCALBRIDGE_RESOURCES_DIR, 'dist'),
            isOverlay: false,
          },
        ]
      : []),
    { dir: path.resolve(MODULE_DIR, 'dist'), isOverlay: false },
    { dir: path.resolve(process.cwd(), 'dist'), isOverlay: false },
  ];

  const seen = new Set<string>();
  const candidatesChecked: Array<{ dir: string; valid: boolean; reason?: string }> = [];
  let overlayInvalidReason: string | undefined;

  for (const item of rawCandidates) {
    const resolved = path.resolve(item.dir);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const check = inspectDistCandidate(resolved, item.isOverlay);
    candidatesChecked.push({ dir: resolved, valid: check.valid, reason: check.reason });
    if (item.isOverlay && !check.valid && fs.existsSync(path.resolve(UPDATES_DIR, 'live-overlay'))) {
      overlayInvalidReason = check.reason || 'incomplete overlay';
    }
    if (check.valid) {
      return {
        distDir: resolved,
        indexHtmlPath: path.resolve(resolved, 'index.html'),
        isOverlay: item.isOverlay,
        overlayInvalidReason,
        assetsCount: check.assetsCount,
        candidatesChecked,
      };
    }
  }

  return {
    distDir: null,
    indexHtmlPath: null,
    isOverlay: false,
    overlayInvalidReason,
    assetsCount: 0,
    candidatesChecked,
  };
}

async function buildSnapshot(
  authenticated: boolean,
  isHostClient: boolean
): Promise<WorkspaceSnapshot> {
  const networkInterfaces = isHostClient
    ? await getPinnedDisplayInterfaces(PORT, state.security.fixedLocalIp)
    : [];
  const mdns = mdnsResponder.getStatus();
  return {
    files: state.files.map(stampVaultMediaToken),
    textSnippets: state.textSnippets,
    hostShares: buildHostSharesWithStatus(),
    devices: isHostClient ? buildConnectedDevices() : [],
    printers: buildAllPrinters(),
    printJobs: state.printJobs,
    networkInterfaces,
    fallbackLanUrls: isHostClient ? buildFallbackLanUrls() : [],
    hostPlatform: process.platform,
    hostHostname: HOST_HOSTNAME,
    osSpoolerAvailable,
    osSpoolerMessage,
    isHostClient,
    ownerName: SYSTEM_OWNER,
    security: getSecurityStatus(authenticated, isHostClient),
    updateStatus: isHostClient
      ? getCurrentUpdateStatus(githubTokenProvider)
      : sanitizeUpdateStatusForLan(getCurrentUpdateStatus(githubTokenProvider)),
    mdnsActive: mdns.active,
    mdnsHostname: mdns.hostname,
    ippPort631Active,
  };
}

function sanitizeUpdateStatusForLan(status: AppUpdateStatus): AppUpdateStatus {
  return {
    ...status,
    canAutoUpdate: false,
    tokenConfigured: undefined,
    tokenSource: undefined,
    authRequired: false,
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
  const hostOnly = msg.type === 'devices:updated';
  const encoded = JSON.stringify(msg);
  const lanUpdateEncoded =
    msg.type === 'update:status'
      ? JSON.stringify({
          type: 'update:status',
          status: sanitizeUpdateStatusForLan(msg.status),
        } satisfies WsServerMessage)
      : encoded;
  for (const s of sessions.values()) {
    if (!s.authenticated) continue;
    if (hostOnly && !s.isHostClient) continue;
    if (msg.type === 'update:status' && !s.isHostClient) {
      safeWsSend(s.ws, lanUpdateEncoded);
      continue;
    }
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
      if (printer.sourceType === 'host-os-driver') {
        printer.status = osSpoolerAvailable ? 'ready' : 'offline';
        return;
      }
      if (printer.sourceType === 'remote-agent-driver') {
        const matched = findActivePrintBridgeSession(printer.hostMachineName);
        printer.agentClientId = matched?.clientId;
        printer.status =
          matched && matched.ws.readyState === WebSocket.OPEN ? 'ready' : 'offline';
        return;
      }
      if (printer.ipAddress && printer.port) {
        const reachable = await probeTcpEndpoint(printer.ipAddress, printer.port);
        printer.status = reachable ? 'ready' : 'offline';
      }
    })
  );
}

interface DispatchJobInput {
  printer: PrinterTarget;
  filePath: string;
  jobFileId: string;
  jobFileName: string;
  jobFileSize: number;
  submittedBy: string;
  copies: number;
  orientation: 'portrait' | 'landscape';
  duplex: 'simplex' | 'long-edge' | 'short-edge';
  colorMode: 'color' | 'monochrome';
  paperWidthMm?: number;
  paperHeightMm?: number;
  hostOrigin?: { shareId: string; relativePath: string } | null;
  spoolName?: string;
  cleanupLocalAfterDispatch?: boolean;
}

function enqueueAndDispatchPrintJob(input: DispatchJobInput): PrintJob {
  const {
    printer,
    filePath,
    jobFileId,
    jobFileName,
    jobFileSize,
    submittedBy,
    copies,
    orientation,
    duplex,
    colorMode,
    paperWidthMm,
    paperHeightMm,
    hostOrigin,
    spoolName,
    cleanupLocalAfterDispatch,
  } = input;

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
    paperWidthMm,
    paperHeightMm,
    status: 'queued',
    statusDetail: 'Queued for spooling...',
    createdAt: now,
    updatedAt: now,
  };

  updateAndBroadcastJob(job);

  const cleanupTemp = () => {
    if (cleanupLocalAfterDispatch) {
      fs.promises.unlink(filePath).catch(() => {});
    }
  };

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
        cleanupTemp();
        return;
      }

      if (printer.sourceType === 'network-raw-9100') {
        const detail = await dispatchRaw9100Print(printer, filePath, job);
        job.status = 'completed';
        job.statusDetail = detail;
        updateAndBroadcastJob(job);
        cleanupTemp();
        return;
      }

      if (printer.sourceType === 'network-ipp') {
        const detail = await dispatchIppPrint(printer, filePath, job);
        job.status = 'completed';
        job.statusDetail = detail;
        updateAndBroadcastJob(job);
        cleanupTemp();
        return;
      }

      if (printer.sourceType === 'virtual-test') {
        await new Promise((r) => setTimeout(r, 850));
        job.status = 'completed';
        job.statusDetail = `Simulated dry-run print (${copies}x, ${orientation}) completed.`;
        updateAndBroadcastJob(job);
        cleanupTemp();
        return;
      }

      if (printer.sourceType === 'remote-agent-driver') {
        const agent =
          (printer.agentClientId ? sessions.get(printer.agentClientId) : undefined) ||
          findActivePrintBridgeSession(printer.hostMachineName);
        if (!agent || agent.ws.readyState !== WebSocket.OPEN) {
          job.status = 'failed';
          job.statusDetail = `Workstation Print Bridge "${printer.hostMachineName}" is offline. Start localbridge-print-agent.mjs on that PC.`;
          updateAndBroadcastJob(job);
          cleanupTemp();
          return;
        }

        let downloadPath = '';
        if (spoolName) {
          const ticket = issueSpoolTicket(spoolName);
          downloadPath = `/api/spool/${encodeURIComponent(spoolName)}?ticket=${ticket}`;
        } else if (hostOrigin) {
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
      cleanupTemp();
    }
  });

  return job;
}

async function syncRawGatewayListeners(): Promise<void> {
  const activePrinters = buildAllPrintersRaw();
  const byKey = new Map<string, PrinterTarget>();
  for (const p of activePrinters) {
    byKey.set(getStablePrinterKey(p), p);
  }

  for (const [printerKey, cfg] of Object.entries(state.printerGateways)) {
    if (!cfg.rawEnabled || !cfg.rawPort) {
      rawGatewayManager.stop(printerKey);
      continue;
    }
    const maxBytes = Math.min(256, state.security.maxFileSizeMb) * 1024 * 1024;
    await rawGatewayManager.ensureListener(
      printerKey,
      cfg.rawPort,
      maxBytes,
      async ({ bytes, remoteIp }) => {
        const currentPrinter = buildAllPrinters().find(
          (p) => p.gateway?.printerKey === printerKey
        );
        if (!currentPrinter) return;
        const spool = await writeSpoolPayloadFile(bytes, undefined, 'raw-9100-job');
        const cleanIp = normalizeClientIp(remoteIp);
        enqueueAndDispatchPrintJob({
          printer: currentPrinter,
          filePath: spool.filePath,
          jobFileId: `raw9100:${spool.spoolName}`,
          jobFileName: `External Print (${spool.ext.toUpperCase()})`,
          jobFileSize: spool.sizeBytes,
          submittedBy: `Raw 9100 · ${cleanIp}`,
          copies: 1,
          orientation: 'portrait',
          duplex: 'simplex',
          colorMode: 'color',
          spoolName: spool.spoolName,
          cleanupLocalAfterDispatch: true,
        });
      }
    );
  }
}

async function startServer(): Promise<void> {
  await refreshPrinters();
  await syncRawGatewayListeners();
  await syncMdnsServices();

  let podBridge: PodCloudBridgeHandle | null = null;

  interface PendingBridgeRpc {
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }
  const pendingBridgeRpc = new Map<string, PendingBridgeRpc>();

  interface PendingFileRelay {
    token: string;
    agentDeviceName: string;
    outdatedAgent: boolean;
    onStream: (
      stream: Readable,
      contentLengthHeader: string | undefined,
      acknowledgeHttp: (statusCode?: number) => void
    ) => void;
    onError: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    wsStream?: PassThrough;
    timeoutMs: number;
  }
  const pendingFileRelays = new Map<string, PendingFileRelay>();

  function sendBridgeRpc<T>(
    agent: WsSession,
    payload: Record<string, unknown>,
    timeoutMs = 15_000
  ): Promise<T> {
    if (agent.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new Error(`Workstation "${agent.deviceName}" is not currently connected.`)
      );
    }
    const requestId = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingBridgeRpc.delete(requestId);
        reject(new Error(`Timed out waiting for response from ${agent.deviceName}.`));
      }, timeoutMs);
      pendingBridgeRpc.set(requestId, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      safeWsSend(agent.ws, JSON.stringify({ ...payload, requestId }));
    });
  }

  function requestRemoteFileStream(
    agent: WsSession,
    share: HostShare,
    relativePath: string,
    onStream: (
      stream: Readable,
      contentLengthHeader: string | undefined,
      acknowledgeHttp: (statusCode?: number) => void
    ) => void,
    onError: (err: Error) => void,
    timeoutMs = 25_000
  ): void {
    if (agent.ws.readyState !== WebSocket.OPEN) {
      onError(new Error(`Workstation "${agent.deviceName}" is offline.`));
      return;
    }
    const requestId = crypto.randomUUID();
    const token = crypto.randomBytes(16).toString('hex');
    const outdatedAgent = (agent.agentProtocolVersion ?? 1) < EXPECTED_AGENT_PROTOCOL_VERSION;
    const buildTimeoutError = () =>
      new Error(
        outdatedAgent
          ? `Share PC "${agent.deviceName}" timed out streaming this file. Download and run the updated localbridge-print-agent.mjs on ${agent.deviceName} for WebSocket fallback streaming.`
          : `Timed out streaming file from ${agent.deviceName}.`
      );

    const timer = setTimeout(() => {
      const entry = pendingFileRelays.get(requestId);
      pendingFileRelays.delete(requestId);
      const err = buildTimeoutError();
      if (entry?.wsStream) {
        entry.wsStream.destroy(err);
      } else {
        onError(err);
      }
    }, timeoutMs);

    pendingFileRelays.set(requestId, {
      token,
      agentDeviceName: agent.deviceName,
      outdatedAgent,
      onStream,
      onError,
      timer,
      timeoutMs,
    });
    safeWsSend(
      agent.ws,
      JSON.stringify({
        type: 'bridge:share_fetch_file',
        requestId,
        shareId: share.id,
        rootPath: share.rootPath,
        relativePath,
        wsFallback: true,
        relayPath: `/api/bridge-file-relay/${requestId}?token=${token}`,
      })
    );
  }

  function fetchRemoteShareFileToSpool(
    agent: WsSession,
    share: HostShare,
    relativePath: string,
    fileName: string
  ): Promise<{ spoolName: string; filePath: string; sizeBytes: number }> {
    return new Promise((resolve, reject) => {
      requestRemoteFileStream(
        agent,
        share,
        relativePath,
        (stream, _contentLen, acknowledgeHttp) => {
          const spoolName = `${crypto.randomUUID()}-${sanitizeFilename(fileName)}`;
          const targetPath = resolveSpoolPath(spoolName);
          const out = fs.createWriteStream(targetPath);
          let bytesWritten = 0;
          let settled = false;

          stream.on('data', (chunk: Buffer) => {
            bytesWritten += chunk.length;
          });
          stream.on('error', (err) => {
            if (settled) return;
            settled = true;
            out.destroy();
            fs.promises.unlink(targetPath).catch(() => {});
            acknowledgeHttp(500);
            reject(err);
          });
          out.on('error', (err) => {
            if (settled) return;
            settled = true;
            fs.promises.unlink(targetPath).catch(() => {});
            acknowledgeHttp(500);
            reject(err);
          });
          out.on('finish', () => {
            if (settled) return;
            settled = true;
            acknowledgeHttp(200);
            resolve({ spoolName, filePath: targetPath, sizeBytes: bytesWritten });
          });
          stream.pipe(out);
        },
        reject
      );
    });
  }

  const app = express();

  // Raw streaming relay route for remote Share PC files (MUST precede express.json())
  app.post('/api/bridge-file-relay/:requestId', (req, res) => {
    const entry = pendingFileRelays.get(req.params.requestId);
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    if (!entry || !constantTimeEqualToken(token, entry.token)) {
      res.status(404).json({ error: 'Relay transfer not found or expired.' });
      return;
    }
    clearTimeout(entry.timer);
    pendingFileRelays.delete(req.params.requestId);
    const contentLenHeader =
      typeof req.headers['content-length'] === 'string'
        ? req.headers['content-length']
        : undefined;
    entry.onStream(req, contentLenHeader, (statusCode = 200) => {
      if (!res.headersSent) {
        if (statusCode >= 400) {
          res.status(statusCode).end();
        } else {
          res.status(statusCode).json({ ok: true });
        }
      }
    });
  });

  app.use(express.json({ limit: '2mb' }));

  const requireAuth: express.RequestHandler = (req, res, next) => {
    if (!isRequestAuthenticated(req)) {
      res.status(401).json({ error: 'LAN access PIN required.' });
      return;
    }
    next();
  };

  const requireAuthOrAgent: express.RequestHandler = (req, res, next) => {
    const agentHeader = req.header('x-pairing-token') || getBearerToken(req);
    if (!isRequestAuthenticated(req) && !verifyAgentAuth(agentHeader, state.security)) {
      res.status(401).json({ error: 'LAN access PIN or valid pairing token required.' });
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
    res.json({ ok: true, hostname: HOST_HOSTNAME, port: PORT, version: getCurrentAppVersion() });
  });

  // Safe LAN URL list for Print Agents & remote clients (supports automatic fallback failover)
  app.get('/api/lan-urls', requireAuthOrAgent, (_req, res) => {
    const fallbackLanUrls = buildFallbackLanUrls();
    res.json({
      preferredUrl: getPreferredLanUrl(),
      fallbackUrls: fallbackLanUrls.map((item) => item.url),
      interfaces: fallbackLanUrls,
    });
  });

  // POD Cloud Bridge status (never exposes secrets)
  app.get('/api/pod-bridge/status', requireAuth, (_req, res) => {
    const enabled = String(process.env.POD_CLOUD_BRIDGE_ENABLED ?? 'true').toLowerCase() !== 'false';
    const bridgeStatus = podBridge?.getStatus() ?? {
      connected: false,
      cloudUrl: (process.env.POD_CLOUD_URL || 'https://podapi.dragongrouplk.com').trim().replace(/\/+$/, ''),
      lastError: enabled ? 'Initializing' : 'Disabled',
    };
    res.json({
      enabled,
      ...bridgeStatus,
    } satisfies PodBridgeStatusInfo);
  });

  // Comprehensive LAN Connection Diagnostics & Self-Test
  app.get('/api/diagnostics/connection', requireAuth, async (_req, res) => {
    const webRootInfo = resolveVerifiedWebRoot();
    const isProdRuntime = process.env.NODE_ENV === 'production';
    const mode: ConnectionDiagnosticsResult['mode'] = isProdRuntime
      ? webRootInfo.distDir
        ? 'production'
        : 'missing-web-root'
      : 'vite-dev';

    const fallbackLanUrls = buildFallbackLanUrls();
    const fixedStatus = computeFixedIpStatus(
      state.security,
      PORT,
      activeBindHost,
      activeBindWarning
    );
    const mdns = mdnsResponder.getStatus();
    const podEnabled =
      String(process.env.POD_CLOUD_BRIDGE_ENABLED ?? 'true').toLowerCase() !== 'false';
    const podRaw = podBridge?.getStatus() ?? {
      connected: false,
      cloudUrl: (process.env.POD_CLOUD_URL || 'https://podapi.dragongrouplk.com')
        .trim()
        .replace(/\/+$/, ''),
      lastError: podEnabled ? 'Not initialized' : 'Disabled',
    };
    const podBridgeInfo: PodBridgeStatusInfo = {
      enabled: podEnabled,
      ...podRaw,
    };

    const probeHttpRoot = (
      targetHost: string
    ): Promise<{ ok: boolean; statusCode: number; detail: string }> =>
      new Promise((resolve) => {
        const probeReq = http.get(
          `http://${targetHost}:${PORT}/`,
          { timeout: 2500 },
          (probeRes) => {
            const chunks: Buffer[] = [];
            let total = 0;
            probeRes.on('data', (chunk: Buffer) => {
              if (total < 8192) {
                chunks.push(chunk);
                total += chunk.length;
              }
            });
            probeRes.on('end', () => {
              const snippet = Buffer.concat(chunks).toString('utf8');
              const isHtml = /<(html|!doctype|div)/i.test(snippet);
              if (probeRes.statusCode === 200 && isHtml) {
                resolve({
                  ok: true,
                  statusCode: 200,
                  detail: `HTTP 200 HTML served cleanly from ${targetHost}:${PORT} (${snippet.length}+ bytes verified).`,
                });
              } else {
                resolve({
                  ok: false,
                  statusCode: probeRes.statusCode || 500,
                  detail: `${targetHost}:${PORT} returned HTTP ${probeRes.statusCode || 500}: ${snippet.slice(0, 120) || 'non-HTML payload'}`,
                });
              }
            });
          }
        );
        probeReq.on('error', (err) =>
          resolve({
            ok: false,
            statusCode: 0,
            detail: `${targetHost}:${PORT} probe failed: ${err.message || 'unknown error'}`,
          })
        );
        probeReq.on('timeout', () => {
          probeReq.destroy();
          resolve({
            ok: false,
            statusCode: 0,
            detail: `${targetHost}:${PORT} root check timed out`,
          });
        });
      });

    const localRootProbe = await probeHttpRoot('127.0.0.1');
    const lanRootProbe =
      activeBindHost !== '0.0.0.0' && activeBindHost !== '127.0.0.1'
        ? await probeHttpRoot(activeBindHost)
        : null;
    const allRootProbesOk = localRootProbe.ok && (lanRootProbe ? lanRootProbe.ok : true);
    const combinedRootDetail = lanRootProbe
      ? `Loopback: ${localRootProbe.detail} · Pinned LAN (${activeBindHost}): ${lanRootProbe.detail}`
      : localRootProbe.detail;

    const checks: DiagnosticsCheckItem[] = [
      {
        id: 'web-root',
        label: 'Web UI Root Bundle (/)',
        status:
          mode === 'vite-dev'
            ? 'pass'
            : webRootInfo.distDir && allRootProbesOk
              ? 'pass'
              : 'fail',
        detail:
          mode === 'vite-dev'
            ? 'Running Vite dev middleware with LAN host support.'
            : webRootInfo.distDir
              ? `Serving ${webRootInfo.isOverlay ? 'live-overlay' : 'bundled'} dist (${webRootInfo.assetsCount} asset files) with direct HTML fallback.`
              : `No valid dist/index.html found (${webRootInfo.candidatesChecked.map((c) => `${c.dir}: ${c.reason}`).join('; ')}).`,
        hint:
          webRootInfo.overlayInvalidReason
            ? `Ignored incomplete live-overlay (${webRootInfo.overlayInvalidReason}).`
            : !allRootProbesOk
              ? combinedRootDetail
              : undefined,
      },
      {
        id: 'http-root-probe',
        label: 'Remote Browser Main Page Test (GET /)',
        status: allRootProbesOk ? 'pass' : 'fail',
        detail: combinedRootDetail,
        hint: allRootProbesOk
          ? undefined
          : 'Restart LocalBridge LAN or reinstall latest desktop build if / fails on loopback or the pinned LAN IP.',
      },
      {
        id: 'bind-ip',
        label: 'LAN Listener & Fixed IP Binding',
        status: fixedStatus.ipMismatch ? 'warn' : 'pass',
        detail:
          activeBindHost === '0.0.0.0'
            ? `Listening on all interfaces (0.0.0.0:${PORT}).`
            : `Strictly bound to ${activeBindHost}:${PORT} (+ 127.0.0.1:${PORT} host loopback).`,
        hint: fixedStatus.bindWarning || (fixedStatus.ipMismatch ? `Configured ${fixedStatus.configuredIp} not detected on adapters right now.` : undefined),
      },
      {
        id: 'fallback-urls',
        label: 'LAN Interfaces & Fallback URLs',
        status: fallbackLanUrls.length > 0 ? 'pass' : 'warn',
        detail:
          fallbackLanUrls.length > 0
            ? `${fallbackLanUrls.length} active LAN interface${fallbackLanUrls.length === 1 ? '' : 's'} ready (${fallbackLanUrls.map((u) => u.url).join(', ')}).`
            : 'No external IPv4 LAN interface detected. Check Wi-Fi or Ethernet connection.',
        hint:
          fallbackLanUrls.length > 0
            ? `If remote browsers time out, allow TCP port ${PORT} in host firewall: ${buildFirewallCommand(PORT)}`
            : undefined,
      },
      {
        id: 'mdns-airprint',
        label: 'mDNS & AirPrint Discovery',
        status: mdns.active || ippPort631Active ? 'pass' : 'warn',
        detail: `mDNS: ${mdns.active ? mdns.hostname : 'inactive'} · IPP port 631: ${ippPort631Active ? 'active' : `shared via port ${PORT}`}`,
      },
      {
        id: 'pod-bridge',
        label: 'POD Cloud Print Bridge',
        status: !podBridgeInfo.enabled
          ? 'warn'
          : podBridgeInfo.connected
            ? 'pass'
            : 'warn',
        detail: !podBridgeInfo.enabled
          ? 'Disabled via POD_CLOUD_BRIDGE_ENABLED=false.'
          : podBridgeInfo.connected
            ? `Connected to ${podBridgeInfo.cloudUrl} (${buildAllPrinters().length} printer(s) synced).`
            : `Reconnecting to ${podBridgeInfo.cloudUrl}${podBridgeInfo.lastError ? ` (${podBridgeInfo.lastError})` : '...'}.`,
      },
    ];

    const payload: ConnectionDiagnosticsResult = {
      checkedAt: new Date().toISOString(),
      hostname: HOST_HOSTNAME,
      platform: process.platform,
      appVersion: getCurrentAppVersion(),
      mode,
      webRoot: webRootInfo.distDir,
      webRootHealthy:
        mode === 'vite-dev'
          ? allRootProbesOk
          : Boolean(webRootInfo.distDir && allRootProbesOk),
      overlayActive: webRootInfo.isOverlay,
      overlayInvalidReason: webRootInfo.overlayInvalidReason,
      assetsCount: webRootInfo.assetsCount,
      port: PORT,
      activeBindHost,
      configuredFixedIp: fixedStatus.configuredIp,
      strictBind: fixedStatus.strictBind,
      ipMismatch: fixedStatus.ipMismatch,
      bindWarning: fixedStatus.bindWarning,
      preferredLanUrl: getPreferredLanUrl(),
      fallbackLanUrls,
      ippPort631Active,
      mdnsActive: mdns.active,
      mdnsHostname: mdns.hostname,
      podBridge: podBridgeInfo,
      firewallCommand: buildFirewallCommand(PORT),
      checks,
    };
    res.json(payload);
  });

  // Safe non-secret version & update summary for Desktop Tray and connected agents
  app.get('/api/updates/summary', (_req, res) => {
    const status = getCurrentUpdateStatus(githubTokenProvider);
    res.json({
      currentVersion: status.currentVersion,
      latestVersion: status.latestVersion,
      releaseTag: status.releaseTag,
      updateAvailable: status.updateAvailable,
      installMode: status.installMode,
      state: status.state,
    });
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

  app.post('/api/security/settings', requireAuth, requireHostOrigin, async (req, res) => {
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
    await syncMdnsServices();
    res.json(status);
  });

  app.post('/api/security/auto-share', requireAuth, requireHostOrigin, async (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    state.security.autoSharePrinters = enabled;
    if (enabled) {
      for (const printer of buildAllPrintersRaw()) {
        ensurePrinterGatewayConfig(getStablePrinterKey(printer));
      }
    }
    saveState(state);
    await syncRawGatewayListeners();
    await syncMdnsServices();
    const printers = buildAllPrinters();
    const mdns = mdnsResponder.getStatus();
    broadcastSecurityUpdated();
    broadcast({ type: 'printers:updated', printers });
    res.json({
      security: getSecurityStatus(true, true),
      printers,
      mdnsActive: mdns.active,
      mdnsHostname: mdns.hostname,
    });
  });

  app.post('/api/security/fixed-ip', requireAuth, requireHostOrigin, async (req, res) => {
    const clear = Boolean(req.body?.clear);
    if (clear) {
      state.security.fixedLocalIp = undefined;
      state.security.fixedIpMode = 'auto';
      state.security.fixedPort = undefined;
      state.security.strictBindFixedIp = false;
      saveState(state);
      await syncMdnsServices();
      broadcastSecurityUpdated();
      res.json({
        security: getSecurityStatus(true, true),
        networkInterfaces: await getPinnedDisplayInterfaces(PORT, state.security.fixedLocalIp),
      });
      return;
    }

    const rawIp = typeof req.body?.fixedLocalIp === 'string' ? req.body.fixedLocalIp.trim() : '';
    if (rawIp) {
      if (!net.isIPv4(rawIp) || rawIp === '0.0.0.0' || rawIp === '255.255.255.255') {
        res.status(400).json({ error: 'Enter a valid local IPv4 address (e.g., 192.168.1.250).' });
        return;
      }
      state.security.fixedLocalIp = rawIp;
      state.security.fixedIpMode = 'pinned';
    } else {
      state.security.fixedLocalIp = undefined;
      state.security.fixedIpMode = 'auto';
    }

    if (req.body?.fixedPort !== undefined && req.body?.fixedPort !== null && req.body?.fixedPort !== '') {
      const parsedPort = Number(req.body.fixedPort);
      if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
        res.status(400).json({ error: 'Fixed port must be between 1024 and 65535.' });
        return;
      }
      state.security.fixedPort = parsedPort;
    } else {
      state.security.fixedPort = undefined;
    }

    if (typeof req.body?.strictBindFixedIp === 'boolean') {
      state.security.strictBindFixedIp = req.body.strictBindFixedIp;
    }

    saveState(state);
    await reconcileBindModeFn?.('fixed-ip-updated');
    await syncMdnsServices();
    broadcastSecurityUpdated();
    res.json({
      security: getSecurityStatus(true, true),
      networkInterfaces: await getPinnedDisplayInterfaces(PORT, state.security.fixedLocalIp),
    });
  });

  app.get('/api/security/static-ip-script', requireAuth, requireHostOrigin, (req, res) => {
    const rawOs = typeof req.query.os === 'string' ? req.query.os.trim().toLowerCase() : 'windows';
    const targetOs: StaticIpScriptTarget =
      rawOs === 'macos' ? 'macos' : rawOs === 'linux' ? 'linux' : 'windows';

    const candidates = getLanInterfaceCandidatesSync(state.security.fixedLocalIp);
    const matched = state.security.fixedLocalIp
      ? candidates.find((c) => c.address === state.security.fixedLocalIp)
      : candidates[0];
    const primary = matched || candidates[0];

    const ipAddress =
      typeof req.query.ip === 'string' && net.isIPv4(req.query.ip.trim())
        ? req.query.ip.trim()
        : state.security.fixedLocalIp || primary?.address || '192.168.1.50';
    const netmask =
      typeof req.query.netmask === 'string' && net.isIPv4(req.query.netmask.trim())
        ? req.query.netmask.trim()
        : primary?.netmask || '255.255.255.0';
    const gateway =
      typeof req.query.gateway === 'string' && net.isIPv4(req.query.gateway.trim())
        ? req.query.gateway.trim()
        : inferGatewayFromIp(ipAddress);
    const ifaceName =
      typeof req.query.iface === 'string' && req.query.iface.trim()
        ? req.query.iface.trim()
        : primary?.name;

    const generated = buildStaticIpScript(targetOs, {
      ipAddress,
      netmask,
      gateway,
      interfaceName: ifaceName,
      port: state.security.fixedPort || PORT,
    });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${generated.filename}"`
    );
    res.send(generated.content);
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
        const clientRecord = stampVaultMediaToken(record);
        created.push(clientRecord);
        broadcast({ type: 'file:added', file: clientRecord });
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
    const clientRecord = stampVaultMediaToken(record);
    broadcast({ type: 'file:added', file: clientRecord });
    res.status(201).json({ file: clientRecord });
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

  // Batch ZIP download for Uploaded Vault files
  app.post('/api/files/download-zip', requireAuth, (req, res) => {
    const rawIds: unknown[] = Array.isArray(req.body?.fileIds) ? req.body.fileIds : [];
    const cleanIds = Array.from(
      new Set<string>(
        rawIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).slice(0, 100)
      )
    );
    if (cleanIds.length === 0) {
      res.status(400).json({ error: 'Select one or more Vault files to download as ZIP.' });
      return;
    }

    const usedNames = new Set<string>();
    const allocateUniqueName = (rawName: string): string => {
      const base = sanitizeFilename(rawName) || 'file.bin';
      if (!usedNames.has(base.toLowerCase())) {
        usedNames.add(base.toLowerCase());
        return base;
      }
      const ext = path.extname(base);
      const stem = ext ? base.slice(0, -ext.length) : base;
      let idx = 2;
      while (usedNames.has(`${stem} (${idx})${ext}`.toLowerCase())) {
        idx += 1;
      }
      const candidate = `${stem} (${idx})${ext}`;
      usedNames.add(candidate.toLowerCase());
      return candidate;
    };

    const MAX_ZIP_RAW_BYTES = 512 * 1024 * 1024;
    let totalBytes = 0;
    const entries: Array<{ relPath: string; fullPath: string }> = [];

    for (const fileId of cleanIds) {
      const file = state.files.find((f) => f.id === fileId);
      if (!file) continue;
      let resolved: string;
      try {
        resolved = resolveVaultPath(file.storedName);
        const st = fs.statSync(resolved);
        if (!st.isFile()) continue;
        totalBytes += st.size;
        if (totalBytes > MAX_ZIP_RAW_BYTES) {
          res.status(400).json({ error: 'Selected Vault files exceed the 512 MB ZIP bundle limit.' });
          return;
        }
        entries.push({
          relPath: allocateUniqueName(file.originalName),
          fullPath: resolved,
        });
      } catch {
        continue;
      }
    }

    if (entries.length === 0) {
      res.status(404).json({ error: 'No valid Vault files found for ZIP export.' });
      return;
    }

    const zipBuf = buildZipFromFileList(entries);
    const zipFilename = 'LocalBridge-Vault-Files.zip';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(zipBuf.length));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${zipFilename}"; filename*=UTF-8''${encodeURIComponent(zipFilename)}`
    );
    res.send(zipBuf);
  });

  // File download / inline preview
  app.get('/api/files/:id/download', (req, res) => {
    const fileId = req.params.id;
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    const mediaToken = typeof req.query.mt === 'string' ? req.query.mt : '';
    const authed =
      isRequestAuthenticated(req) ||
      (ticket.length > 0 && consumeDownloadTicket(ticket, fileId)) ||
      (mediaToken.length > 0 && verifyVaultMediaToken(mediaToken, fileId));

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
    if (inline) {
      res.setHeader('Cache-Control', 'private, max-age=300');
    }
    sendFileAllowDotfiles(res, resolved);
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

  // Two-way LAN copy-paste text sharing
  app.get('/api/texts', requireAuth, (_req, res) => {
    res.json({ textSnippets: state.textSnippets });
  });

  app.post('/api/texts', requireAuth, (req, res) => {
    const body = (req.body || {}) as {
      text?: unknown;
      title?: unknown;
      deviceName?: unknown;
    };
    const rawText = typeof body.text === 'string' ? body.text : '';
    if (!rawText.trim()) {
      res.status(400).json({ error: 'Text snippet cannot be empty.' });
      return;
    }
    if (rawText.length > 65536) {
      res.status(413).json({
        error: 'Text snippet exceeds the 65,536 character limit. Share larger content as a file.',
      });
      return;
    }

    const rawTitle =
      typeof body.title === 'string' ? body.title.trim().slice(0, 100) : '';
    const deviceRaw =
      typeof body.deviceName === 'string'
        ? body.deviceName
        : req.header('x-device-name') || 'LAN Device';
    const createdByDevice = deviceRaw.trim().slice(0, 48) || 'LAN Device';

    const item: SharedTextItem = {
      id: crypto.randomUUID(),
      text: rawText,
      title: rawTitle || undefined,
      createdByDevice,
      createdByIp: normalizeClientIp(req.socket.remoteAddress || req.ip),
      createdAt: new Date().toISOString(),
    };

    state.textSnippets.unshift(item);
    if (state.textSnippets.length > 200) {
      state.textSnippets = state.textSnippets.slice(0, 200);
    }
    saveState(state);
    broadcast({ type: 'text:added', item });
    res.status(201).json({ item });
  });

  app.delete('/api/texts/:id', requireAuth, (req, res) => {
    const idx = state.textSnippets.findIndex((t) => t.id === req.params.id);
    if (idx < 0) {
      res.status(404).json({ error: 'Text snippet not found.' });
      return;
    }
    const [removed] = state.textSnippets.splice(idx, 1);
    saveState(state);
    broadcast({ type: 'text:deleted', textId: removed.id });
    res.json({ ok: true });
  });

  app.delete('/api/texts', requireAuth, (_req, res) => {
    state.textSnippets = [];
    saveState(state);
    broadcast({ type: 'texts:cleared' });
    res.json({ ok: true });
  });

  // Zero-copy host & Share PC folder sharing (host manages links; all LAN clients have read-only browse/download/print)
  app.get('/api/host-fs/browse', requireAuth, requireHostOrigin, async (req, res) => {
    const requestedPath = typeof req.query.path === 'string' ? req.query.path : undefined;
    const agentId = typeof req.query.agentId === 'string' ? req.query.agentId.trim() : '';

    if (agentId) {
      const agent = sessions.get(agentId);
      if (
        !agent ||
        agent.kind !== 'print-bridge' ||
        !agent.authenticated ||
        agent.ws.readyState !== WebSocket.OPEN
      ) {
        res.status(503).json({
          error: 'Selected Share PC is currently offline or disconnected.',
        });
        return;
      }
      if (!agent.remoteBrowseEnabled) {
        res.status(403).json({
          error: `Remote folder browsing is disabled on ${agent.deviceName} (--no-remote-browse). Pass --share on that PC instead.`,
        });
        return;
      }
      try {
        const result = await sendBridgeRpc<HostFsPickerResult>(agent, {
          type: 'bridge:fs_browse',
          path: requestedPath,
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : `Unable to inspect folders on ${agent.deviceName}.`,
        });
      }
      return;
    }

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
    const sourceKind =
      req.body?.sourceKind === 'remote-agent' ? 'remote-agent' : 'host';
    const agentClientId =
      typeof req.body?.agentClientId === 'string' ? req.body.agentClientId.trim() : '';
    const requestedMachine =
      typeof req.body?.machineName === 'string' ? req.body.machineName.trim() : '';
    const deviceName =
      typeof req.body?.deviceName === 'string' && req.body.deviceName.trim()
        ? req.body.deviceName.trim()
        : HOST_HOSTNAME;

    if (sourceKind === 'remote-agent') {
      if (!folderPath.trim()) {
        res.status(400).json({ error: 'Enter a folder path on the selected Share PC.' });
        return;
      }
      const agent =
        (agentClientId ? sessions.get(agentClientId) : undefined) ||
        findActivePrintBridgeSession(requestedMachine);

      if (
        !agent ||
        agent.kind !== 'print-bridge' ||
        !agent.authenticated ||
        agent.ws.readyState !== WebSocket.OPEN
      ) {
        res.status(503).json({
          error: `Share PC "${requestedMachine || 'workstation'}" is offline. Keep localbridge-print-agent.mjs running on that PC.`,
        });
        return;
      }

      if (!agent.remoteBrowseEnabled) {
        res.status(403).json({
          error: `Remote folder picking is disabled on ${agent.deviceName} (--no-remote-browse). Share folders using --share on its command line.`,
        });
        return;
      }

      try {
        const verified = await sendBridgeRpc<HostFsPickerResult>(agent, {
          type: 'bridge:fs_browse',
          path: folderPath.trim(),
        });
        const canonicalRoot = (verified.currentPath || folderPath.trim()).trim();
        const machineName = agent.deviceName || requestedMachine || 'Share PC';
        const machineKey = machineName.trim().toLowerCase();
        const targetKey = normalizeShareRootKey(canonicalRoot);

        // If the agent already exposes this path via CLI --share, return it without duplicating
        const cliMatch = agent.bridgedShares.find(
          (s) => normalizeShareRootKey(s.rootPath) === targetKey
        );
        if (cliMatch) {
          res.status(200).json({
            share: {
              ...cliMatch,
              sourceKind: 'remote-agent',
              machineName,
              agentClientId: agent.clientId,
              managedByAgent: true,
              exists: true,
            },
            hostShares: buildHostSharesWithStatus(),
          });
          return;
        }

        const existing = state.hostShares.find(
          (s) =>
            s.sourceKind === 'remote-agent' &&
            (s.machineName || s.addedByDevice || '').trim().toLowerCase() === machineKey &&
            normalizeShareRootKey(s.rootPath) === targetKey
        );
        if (existing) {
          if (customLabel && customLabel.trim()) {
            existing.label = customLabel.trim().slice(0, 80);
            saveState(state);
            const list = buildHostSharesWithStatus();
            broadcast({ type: 'host-shares:updated', hostShares: list });
          }
          res.status(200).json({
            share: {
              ...existing,
              agentClientId: agent.clientId,
              exists: true,
            },
            hostShares: buildHostSharesWithStatus(),
          });
          return;
        }

        const derivedName =
          canonicalRoot.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ||
          canonicalRoot;
        const cleanLabel = (
          customLabel && customLabel.trim() ? customLabel.trim() : derivedName
        ).slice(0, 80);

        const remoteShare: HostShare = {
          id: crypto.randomUUID(),
          label: cleanLabel,
          rootPath: canonicalRoot,
          addedByDevice: deviceName,
          createdAt: new Date().toISOString(),
          exists: true,
          sourceKind: 'remote-agent',
          machineName,
          agentClientId: agent.clientId,
        };

        state.hostShares.unshift(remoteShare);
        saveState(state);
        const list = buildHostSharesWithStatus();
        broadcast({ type: 'host-shares:updated', hostShares: list });
        res.status(201).json({ share: remoteShare, hostShares: list });
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : `Could not share folder from ${agent.deviceName}.`,
        });
      }
      return;
    }

    try {
      const share = await createHostShareRecord(folderPath, customLabel, deviceName);
      const existing = state.hostShares.find(
        (s) =>
          s.sourceKind !== 'remote-agent' &&
          normalizeShareRootKey(s.rootPath) === normalizeShareRootKey(share.rootPath)
      );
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
    if (req.params.id.startsWith('agent-share:')) {
      res.status(400).json({
        error:
          'This folder is shared automatically via --share on the Share PC agent. Stop or restart that agent without the --share flag to remove it.',
      });
      return;
    }
    const idx = state.hostShares.findIndex((s) => s.id === req.params.id);
    if (idx < 0) {
      res.status(404).json({ error: 'Shared folder not found.' });
      return;
    }
    // Unlink registry entry only — never delete files on disk
    state.hostShares.splice(idx, 1);
    saveState(state);
    const list = buildHostSharesWithStatus();
    broadcast({ type: 'host-shares:updated', hostShares: list });
    res.json({ ok: true, hostShares: list });
  });

  app.get('/api/host-shares/:id/browse', requireAuth, async (req, res) => {
    const found = findShareById(req.params.id);
    if (!found) {
      res.status(404).json({ error: 'Shared folder not found.' });
      return;
    }
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    try {
      if (found.share.sourceKind === 'remote-agent') {
        if (!found.agent || found.agent.ws.readyState !== WebSocket.OPEN) {
          res.status(503).json({
            error: `Share PC "${found.share.machineName || 'workstation'}" is currently offline.`,
          });
          return;
        }
        const result = await sendBridgeRpc<HostShareBrowseResult>(found.agent, {
          type: 'bridge:share_browse',
          shareId: found.share.id,
          label: found.share.label,
          rootPath: found.share.rootPath,
          createdAt: found.share.createdAt,
          relativePath: relPath,
        });
        result.files = result.files.map((f) => ({
          ...f,
          mediaToken: issueHostMediaToken(found.share.id, f.relativePath),
        }));
        res.json(result);
        return;
      }

      const result = await listHostShareContents(found.share, relPath);
      result.files = result.files.map((f) => ({
        ...f,
        mediaToken: issueHostMediaToken(found.share.id, f.relativePath),
      }));
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not browse shared folder.',
      });
    }
  });

  app.post('/api/host-shares/:id/download-ticket', requireAuth, async (req, res) => {
    const found = findShareById(req.params.id);
    if (!found) {
      res.status(404).json({ error: 'Shared folder not found.' });
      return;
    }
    const rawPath = typeof req.body?.path === 'string' ? req.body.path : '';
    try {
      if (found.share.sourceKind === 'remote-agent') {
        if (!found.agent || found.agent.ws.readyState !== WebSocket.OPEN) {
          res.status(503).json({
            error: `Share PC "${found.share.machineName || 'workstation'}" is currently offline.`,
          });
          return;
        }
        const cleanRelativePath = normalizeRelativePath(rawPath);
        if (!cleanRelativePath) {
          throw new Error('Select a file inside the shared folder.');
        }
        const ticket = issueHostFileTicket(found.share.id, cleanRelativePath);
        res.json({ ticket });
        return;
      }

      const { cleanRelativePath } = await resolveHostShareTarget(found.share, rawPath, 'file');
      const ticket = issueHostFileTicket(found.share.id, cleanRelativePath);
      res.json({ ticket });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid file selection.',
      });
    }
  });

  app.get('/api/host-shares/:id/download', async (req, res) => {
    const found = findShareById(req.params.id);
    if (!found) {
      res.status(404).json({ error: 'Shared folder not found.' });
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
    const mediaToken = typeof req.query.mt === 'string' ? req.query.mt : '';
    const authed =
      isRequestAuthenticated(req) ||
      (ticket.length > 0 && consumeHostFileTicket(ticket, found.share.id, cleanRelPath)) ||
      (mediaToken.length > 0 && verifyHostMediaToken(mediaToken, found.share.id, cleanRelPath));

    if (!authed) {
      res.status(401).json({ error: 'Unauthorized file access.' });
      return;
    }

    if (found.share.sourceKind === 'remote-agent') {
      if (!found.agent || found.agent.ws.readyState !== WebSocket.OPEN) {
        res.status(503).json({
          error: `Share PC "${found.share.machineName || 'workstation'}" is currently offline.`,
        });
        return;
      }
      const fileName = path.basename(cleanRelPath) || 'shared-file.bin';
      const inline = req.query.inline === '1';
      const encodedName = encodeURIComponent(fileName);
      let handled = false;

      requestRemoteFileStream(
        found.agent,
        found.share,
        cleanRelPath,
        (stream, contentLengthHeader, acknowledgeHttp) => {
          if (handled) {
            stream.resume();
            acknowledgeHttp(410);
            return;
          }
          handled = true;
          res.setHeader('Content-Type', guessMimeType(fileName));
          res.setHeader(
            'Content-Disposition',
            `${inline ? 'inline' : 'attachment'}; filename="${fileName.replace(/"/g, '')}"; filename*=UTF-8''${encodedName}`
          );
          if (inline) {
            res.setHeader('Cache-Control', 'private, max-age=300');
          }
          if (contentLengthHeader) res.setHeader('Content-Length', contentLengthHeader);

          const onClientClose = () => {
            stream.destroy();
          };
          res.once('close', onClientClose);

          stream.on('error', () => {
            res.off('close', onClientClose);
            if (!res.headersSent) res.status(502).json({ error: 'Remote file stream failed.' });
            else res.destroy();
            acknowledgeHttp(502);
          });
          stream.on('end', () => {
            res.off('close', onClientClose);
            acknowledgeHttp(200);
          });
          stream.pipe(res);
        },
        (err) => {
          if (handled) return;
          handled = true;
          if (!res.headersSent) {
            res.status(502).json({ error: err.message || 'Remote file unavailable.' });
          }
        }
      );
      return;
    }

    try {
      const { targetReal } = await resolveHostShareTarget(found.share, cleanRelPath, 'file');
      const fileName = path.basename(targetReal);
      const inline = req.query.inline === '1';
      const encodedName = encodeURIComponent(fileName);
      res.setHeader('Content-Type', guessMimeType(fileName));
      res.setHeader(
        'Content-Disposition',
        `${inline ? 'inline' : 'attachment'}; filename="${fileName.replace(/"/g, '')}"; filename*=UTF-8''${encodedName}`
      );
      if (inline) {
        res.setHeader('Cache-Control', 'private, max-age=300');
      }
      sendFileAllowDotfiles(res, targetReal);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Host file not found.',
      });
    }
  });

  app.post('/api/host-shares/:id/download-zip', requireAuth, async (req, res) => {
    const found = findShareById(req.params.id);
    if (!found) {
      res.status(404).json({ error: 'Shared folder not found.' });
      return;
    }

    const rawPaths: unknown[] = Array.isArray(req.body?.paths) ? req.body.paths : [];
    const cleanPaths: string[] = Array.from(
      new Set<string>(
        rawPaths
          .filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
          .slice(0, 100)
      )
    );
    if (cleanPaths.length === 0) {
      res.status(400).json({ error: 'Select one or more files to download as ZIP.' });
      return;
    }

    const tempSpoolFiles: string[] = [];
    const zipEntries: Array<{ relPath: string; fullPath: string }> = [];
    const usedNames = new Set<string>();
    let totalBytes = 0;
    const MAX_ZIP_RAW_BYTES = 512 * 1024 * 1024;

    const allocateUniqueName = (rawRel: string): string => {
      const base = path.basename(rawRel) || 'file.bin';
      if (!usedNames.has(base.toLowerCase())) {
        usedNames.add(base.toLowerCase());
        return base;
      }
      const ext = path.extname(base);
      const stem = ext ? base.slice(0, -ext.length) : base;
      let idx = 2;
      while (usedNames.has(`${stem} (${idx})${ext}`.toLowerCase())) {
        idx += 1;
      }
      const candidate = `${stem} (${idx})${ext}`;
      usedNames.add(candidate.toLowerCase());
      return candidate;
    };

    try {
      if (found.share.sourceKind === 'remote-agent') {
        if (!found.agent || found.agent.ws.readyState !== WebSocket.OPEN) {
          res.status(503).json({
            error: `Share PC "${found.share.machineName || 'workstation'}" is currently offline.`,
          });
          return;
        }
        for (const rawRel of cleanPaths) {
          const cleanRel = normalizeRelativePath(rawRel);
          if (!cleanRel) continue;
          const fileName = path.basename(cleanRel) || 'file.bin';
          const spooled = await fetchRemoteShareFileToSpool(
            found.agent,
            found.share,
            cleanRel,
            fileName
          );
          tempSpoolFiles.push(spooled.filePath);
          totalBytes += spooled.sizeBytes;
          if (totalBytes > MAX_ZIP_RAW_BYTES) {
            throw new Error('Selected files exceed the 512 MB ZIP bundle limit.');
          }
          zipEntries.push({
            relPath: allocateUniqueName(cleanRel),
            fullPath: spooled.filePath,
          });
        }
      } else {
        for (const rawRel of cleanPaths) {
          const { targetReal, cleanRelativePath, stat } = await resolveHostShareTarget(
            found.share,
            rawRel,
            'file'
          );
          totalBytes += stat.size;
          if (totalBytes > MAX_ZIP_RAW_BYTES) {
            throw new Error('Selected files exceed the 512 MB ZIP bundle limit.');
          }
          zipEntries.push({
            relPath: allocateUniqueName(cleanRelativePath),
            fullPath: targetReal,
          });
        }
      }

      if (zipEntries.length === 0) {
        res.status(400).json({ error: 'No valid files selected for ZIP download.' });
        return;
      }

      const zipBuf = buildZipFromFileList(zipEntries);
      const safeLabel = sanitizeFilename(found.share.label || 'shared-folder').replace(/\s+/g, '-');
      const zipFilename = `${safeLabel}-files.zip`;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${zipFilename}"; filename*=UTF-8''${encodeURIComponent(zipFilename)}`
      );
      res.send(zipBuf);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not build ZIP download.',
      });
    } finally {
      for (const tempPath of tempSpoolFiles) {
        fs.promises.unlink(tempPath).catch(() => {});
      }
    }
  });

  app.get('/api/host-shares/:id/local-path', requireHostOrigin, async (req, res) => {
    const desktopSecret = (process.env.LOCALBRIDGE_DESKTOP_IPC_SECRET || '').trim();
    const providedSecret = String(req.headers['x-localbridge-desktop-secret'] || '').trim();
    if (!desktopSecret || !constantTimeEqualToken(desktopSecret, providedSecret)) {
      res.status(403).json({ error: 'Desktop drag helper access denied.' });
      return;
    }

    const found = findShareById(req.params.id);
    if (!found || found.share.sourceKind === 'remote-agent') {
      res.status(404).json({ error: 'Local host share file not found.' });
      return;
    }

    const rawRel = typeof req.query.path === 'string' ? req.query.path : '';
    try {
      const { targetReal } = await resolveHostShareTarget(found.share, rawRel, 'file');
      res.json({ filePath: targetReal });
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Host file not found.',
      });
    }
  });

  // Printers endpoints
  app.post('/api/printers/rescan', requireAuth, async (_req, res) => {
    await refreshPrinters();
    await syncRawGatewayListeners();
    await syncMdnsServices();
    const printers = buildAllPrinters();
    broadcast({ type: 'printers:updated', printers });
    podBridge?.syncPrinters();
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

    if (sourceType === 'host-os-driver') {
      const osDriverName =
        (typeof req.body?.osDriverName === 'string' && req.body.osDriverName.trim()) ||
        name;
      const printer: PrinterTarget = {
        id: `manual-os:${crypto.randomUUID()}`,
        name,
        sourceType: 'host-os-driver',
        hostMachineName: HOST_HOSTNAME,
        osDriverName: osDriverName.slice(0, 120),
        driverDetail: `Manual Host Driver · ${osDriverName.slice(0, 120)}`,
        status: osSpoolerAvailable ? 'ready' : 'offline',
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
      return;
    }

    if (sourceType === 'remote-agent-driver') {
      const osDriverName =
        (typeof req.body?.osDriverName === 'string' && req.body.osDriverName.trim()) ||
        name;
      const targetHost =
        typeof req.body?.hostMachineName === 'string' && req.body.hostMachineName.trim()
          ? req.body.hostMachineName.trim().slice(0, 80)
          : '';
      if (!targetHost) {
        res.status(400).json({
          error: 'Specify the Windows/workstation PC name running the Print Bridge agent.',
        });
        return;
      }
      const matched = findActivePrintBridgeSession(targetHost);
      const printer: PrinterTarget = {
        id: `manual-agent:${crypto.randomUUID()}`,
        name,
        sourceType: 'remote-agent-driver',
        hostMachineName: targetHost,
        osDriverName: osDriverName.slice(0, 120),
        agentClientId: matched?.clientId,
        driverDetail: `Manual Driver (${targetHost}) · ${osDriverName.slice(0, 120)}`,
        status:
          matched && matched.ws.readyState === WebSocket.OPEN ? 'ready' : 'offline',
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
      return;
    }

    if (sourceType !== 'network-raw-9100' && sourceType !== 'network-ipp') {
      res.status(400).json({ error: 'Unsupported printer connection type.' });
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
    podBridge?.syncPrinters();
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
      podBridge?.syncPrinters();
    }
    res.json({ printer });
  });

  app.delete('/api/printers/:id', requireAuth, async (req, res) => {
    const idx = state.networkPrinters.findIndex((p) => p.id === req.params.id);
    if (idx < 0) {
      res.status(404).json({ error: 'Printer not found or is auto-discovered.' });
      return;
    }
    const [removed] = state.networkPrinters.splice(idx, 1);
    const key = getStablePrinterKey(removed);
    rawGatewayManager.stop(key);
    delete state.printerGateways[key];
    saveState(state);
    await syncMdnsServices();
    const printers = buildAllPrinters();
    broadcast({ type: 'printers:updated', printers });
    podBridge?.syncPrinters();
    res.json({ printers });
  });

  // System Printer Gateway management (IPP URL tokens, Raw TCP 9100 listener, 1-click OS setup scripts)
  app.post('/api/printers/:id/gateway', requireAuth, async (req, res) => {
    const printer = buildAllPrinters().find((p) => p.id === req.params.id);
    if (!printer || !printer.gateway) {
      res.status(404).json({ error: 'Printer not found.' });
      return;
    }

    const printerKey = printer.gateway.printerKey;
    const cfg = ensurePrinterGatewayConfig(printerKey);

    if (req.body?.regenerateToken === true) {
      cfg.token = crypto.randomBytes(12).toString('hex');
    }

    if (typeof req.body?.rawEnabled === 'boolean') {
      cfg.rawEnabled = req.body.rawEnabled;
      if (cfg.rawEnabled) {
        cfg.rawUserDisabled = false;
        const requestedPort = Number(req.body?.rawPort);
        if (Number.isInteger(requestedPort) && requestedPort >= 9101 && requestedPort <= 65535) {
          const conflict = Object.entries(state.printerGateways).find(
            ([k, v]) => k !== printerKey && v.rawEnabled && v.rawPort === requestedPort
          );
          if (conflict) {
            res.status(409).json({
              error: `TCP port ${requestedPort} is already assigned to another shared printer.`,
            });
            return;
          }
          cfg.rawPort = requestedPort;
        } else if (!cfg.rawPort) {
          cfg.rawPort = allocateNextRawPort();
        }
      } else {
        cfg.rawUserDisabled = true;
      }
    }

    saveState(state);
    await syncRawGatewayListeners();
    await syncMdnsServices();
    const printers = buildAllPrinters();
    broadcast({ type: 'printers:updated', printers });
    podBridge?.syncPrinters();
    const updated = printers.find((p) => p.id === printer.id);
    res.json({ printer: updated, printers });
  });

  const resolveLanOriginForScripts = async (
    req: express.Request
  ): Promise<{ origin: string; hostIp: string }> => {
    const interfaces = await getLanInterfaces(PORT, state.security.fixedLocalIp);
    const reqHost = (req.headers.host || '').trim();
    const requestedHost =
      typeof req.query.host === 'string' ? req.query.host.trim() : '';
    const pinnedIp = state.security.fixedLocalIp?.trim();

    let selectedOrigin = '';
    if (requestedHost && isValidLanHost(requestedHost.split(':')[0])) {
      selectedOrigin = `http://${requestedHost}`;
    } else if (pinnedIp && net.isIPv4(pinnedIp)) {
      selectedOrigin = `http://${pinnedIp}:${PORT}`;
    } else if (reqHost && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqHost)) {
      selectedOrigin = `http://${reqHost}`;
    } else if (interfaces[0]?.url) {
      selectedOrigin = interfaces[0].url;
    } else {
      selectedOrigin = `http://${reqHost || `192.168.1.250:${PORT}`}`;
    }

    let hostIp = '';
    try {
      hostIp = new URL(selectedOrigin).hostname;
    } catch {
      hostIp = interfaces[0]?.address || pinnedIp || '192.168.1.250';
    }
    return { origin: selectedOrigin, hostIp };
  };

  app.get('/api/printers/windows-setup-all', requireAuth, async (req, res) => {
    const { origin } = await resolveLanOriginForScripts(req);
    const entries = buildAllPrinters()
      .filter((p) => Boolean(p.gateway?.ippPath))
      .map((p) => ({
        printerName: p.name,
        ippUrl: `${origin}${p.gateway!.ippPath}`,
      }));

    const { filename, content } = generateAllPrintersWindowsSetupScript(entries, origin);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(content);
  });

  app.get('/api/printers/:id/setup-script', requireAuth, async (req, res) => {
    const osTarget = req.query.os;
    if (osTarget !== 'windows' && osTarget !== 'macos' && osTarget !== 'linux') {
      res.status(400).json({ error: 'Specify os=windows, macos, or linux.' });
      return;
    }

    const printer = buildAllPrinters().find((p) => p.id === req.params.id);
    if (!printer || !printer.gateway) {
      res.status(404).json({ error: 'Printer not found.' });
      return;
    }

    const { origin, hostIp } = await resolveLanOriginForScripts(req);
    const ippUrl = `${origin}${printer.gateway.ippPath}`;

    const { filename, content } = generatePrinterSetupScript(osTarget, {
      printerName: printer.name,
      ippUrl,
      rawPort: printer.gateway.rawEnabled ? printer.gateway.rawPort : undefined,
      hostIp,
    });

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(content);
  });

  // One-time spool file download for Remote Print Bridge agents
  app.get('/api/spool/:spoolName', (req, res) => {
    const safeName = path.basename(req.params.spoolName || '');
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    const authed =
      isRequestAuthenticated(req) ||
      (ticket.length > 0 && consumeSpoolTicket(ticket, safeName));
    if (!authed) {
      res.status(401).json({ error: 'Unauthorized spool download.' });
      return;
    }
    let resolved = '';
    try {
      resolved = resolveSpoolPath(safeName);
    } catch {
      res.status(400).json({ error: 'Invalid spool reference.' });
      return;
    }
    if (!fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Spool file expired or not found.' });
      return;
    }
    sendFileAllowDotfiles(res, resolved);
  });

  // IPP/1.1 & IPP/2.0 System Printer Gateway (used by Acrobat Reader, Word, Chrome, Windows, macOS, Linux, Android)
  interface PendingIppJob {
    id: number;
    printerKey: string;
    jobName: string;
    userName: string;
    copies: number;
    orientation: 'portrait' | 'landscape';
    duplex: 'simplex' | 'long-edge' | 'short-edge';
    colorMode: 'color' | 'monochrome';
    mimeType?: string;
    printJobId?: string;
    stateCode: number;
  }
  const ippJobs = new Map<number, PendingIppJob>();
  let nextIppJobId = 100;

  const resolveDefaultGatewayPrinter = (): {
    printer: PrinterTarget;
    printerKey: string;
    token: string;
  } | null => {
    const all = buildAllPrinters().filter((p) => Boolean(p.gateway?.token));
    const chosen =
      all.find((p) => p.isDefault && p.status === 'ready') ||
      all.find((p) => p.status === 'ready') ||
      all[0];
    if (!chosen || !chosen.gateway?.token) return null;
    return {
      printer: chosen,
      printerKey: getStablePrinterKey(chosen),
      token: chosen.gateway.token,
    };
  };

  const handleIppGet = (
    req: express.Request,
    res: express.Response,
    match: { printer: PrinterTarget; printerKey: string; token: string } | null
  ) => {
    if (!match) {
      res.status(404).json({ error: 'Unknown or revoked printer gateway token.' });
      return;
    }
    res.json({
      ok: true,
      printer: match.printer.name,
      sourceType: match.printer.sourceType,
      status: match.printer.status,
      ippUriPath: `/ipp/printers/${match.token}`,
    });
  };

  const handleIppPost = async (
    req: express.Request,
    res: express.Response,
    match: { printer: PrinterTarget; printerKey: string; token: string } | null
  ) => {
    if (!match) {
      res.status(404).end();
      return;
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    let parsed;
    try {
      parsed = parseIppRequest(rawBody);
    } catch (err) {
      const failBuf = buildIppResponse(1, 1, 0x0400, 1, [
        {
          groupTag: 0x01,
          attrs: [
            { tag: 0x47, name: 'attributes-charset', values: [ippStr('utf-8')] },
            { tag: 0x48, name: 'attributes-natural-language', values: [ippStr('en')] },
            {
              tag: 0x41,
              name: 'status-message',
              values: [ippStr(err instanceof Error ? err.message : 'client-error-bad-request')],
            },
          ],
        },
      ]);
      res.status(200).setHeader('Content-Type', 'application/ipp').send(failBuf);
      return;
    }

    const hostHeader = req.headers.host || `${state.security.fixedLocalIp || 'localhost'}:${PORT}`;
    const printerUri = `ipp://${hostHeader}/ipp/printers/${match.token}`;
    const printerUuid = getDeterministicPrinterUuid(match.printerKey);
    const urfCapabilities = [
      ippStr('W8'),
      ippStr('SRGB24'),
      ippStr('CP1'),
      ippStr('RS300'),
      ippStr('RS600'),
      ...(match.printer.capabilities.duplex ? [ippStr('DM1')] : []),
    ];
    const baseOpAttrs: IppOutputAttr[] = [
      { tag: 0x47, name: 'attributes-charset', values: [ippStr('utf-8')] },
      { tag: 0x48, name: 'attributes-natural-language', values: [ippStr('en')] },
    ];

    if (parsed.operationId === IPP_OP_GET_PRINTER_ATTRIBUTES) {
      const printerState =
        match.printer.status === 'offline' ? 5 : match.printer.status === 'busy' ? 4 : 3;
      const printerAttrs: IppOutputAttr[] = [
        { tag: 0x45, name: 'printer-uri-supported', values: [ippStr(printerUri)] },
        { tag: 0x45, name: 'printer-uuid', values: [ippStr(`urn:uuid:${printerUuid}`)] },
        { tag: 0x45, name: 'printer-more-info', values: [ippStr(`http://${hostHeader}/`)] },
        { tag: 0x44, name: 'uri-security-supported', values: [ippStr('none')] },
        { tag: 0x44, name: 'uri-authentication-supported', values: [ippStr('none')] },
        { tag: 0x42, name: 'printer-name', values: [ippStr(match.printer.name)] },
        {
          tag: 0x41,
          name: 'printer-info',
          values: [ippStr(`DragonGroup LocalBridge · ${match.printer.name}`)],
        },
        {
          tag: 0x41,
          name: 'printer-location',
          values: [ippStr(match.printer.hostMachineName || HOST_HOSTNAME)],
        },
        {
          tag: 0x41,
          name: 'printer-make-and-model',
          values: [ippStr('DragonGroup LocalBridge AirPrint Universal IPP')],
        },
        { tag: 0x23, name: 'printer-state', values: [ippInt32(printerState)] },
        {
          tag: 0x44,
          name: 'printer-state-reasons',
          values: [ippStr(match.printer.status === 'offline' ? 'offline-report' : 'none')],
        },
        {
          tag: 0x22,
          name: 'printer-is-accepting-jobs',
          values: [ippBool(true)],
        },
        {
          tag: 0x21,
          name: 'queued-job-count',
          values: [
            ippInt32(
              state.printJobs.filter(
                (j) =>
                  j.printerId === match.printer.id &&
                  (j.status === 'queued' || j.status === 'spooling')
              ).length
            ),
          ],
        },
        {
          tag: 0x44,
          name: 'ipp-versions-supported',
          values: [ippStr('1.1'), ippStr('2.0')],
        },
        {
          tag: 0x44,
          name: 'ipp-features-supported',
          values: [ippStr('airprint-1.7'), ippStr('ipp-everywhere')],
        },
        {
          tag: 0x23,
          name: 'operations-supported',
          values: [
            ippInt32(IPP_OP_PRINT_JOB),
            ippInt32(IPP_OP_VALIDATE_JOB),
            ippInt32(IPP_OP_CREATE_JOB),
            ippInt32(IPP_OP_SEND_DOCUMENT),
            ippInt32(IPP_OP_CANCEL_JOB),
            ippInt32(IPP_OP_GET_JOB_ATTRIBUTES),
            ippInt32(IPP_OP_GET_JOBS),
            ippInt32(IPP_OP_GET_PRINTER_ATTRIBUTES),
          ],
        },
        { tag: 0x47, name: 'charset-configured', values: [ippStr('utf-8')] },
        { tag: 0x47, name: 'charset-supported', values: [ippStr('utf-8')] },
        { tag: 0x48, name: 'natural-language-configured', values: [ippStr('en')] },
        {
          tag: 0x48,
          name: 'generated-natural-language-supported',
          values: [ippStr('en')],
        },
        {
          tag: 0x49,
          name: 'document-format-default',
          values: [ippStr('application/pdf')],
        },
        {
          tag: 0x49,
          name: 'document-format-supported',
          values: [
            ippStr('image/urf'),
            ippStr('application/pdf'),
            ippStr('image/pwg-raster'),
            ippStr('application/postscript'),
            ippStr('image/jpeg'),
            ippStr('image/png'),
            ippStr('text/plain'),
            ippStr('application/octet-stream'),
          ],
        },
        { tag: 0x44, name: 'urf-supported', values: urfCapabilities },
        {
          tag: 0x32,
          name: 'pwg-raster-document-resolution-supported',
          values: [ippResolution(300, 300), ippResolution(600, 600)],
        },
        {
          tag: 0x44,
          name: 'pwg-raster-document-sheet-back',
          values: [ippStr('normal')],
        },
        {
          tag: 0x44,
          name: 'pwg-raster-document-type-supported',
          values: [ippStr('srgb_8'), ippStr('sgray_8')],
        },
        { tag: 0x44, name: 'media-default', values: [ippStr('iso_a4_210x297mm')] },
        {
          tag: 0x44,
          name: 'media-supported',
          values: [
            ippStr('na_letter_8.5x11in'),
            ippStr('iso_a4_210x297mm'),
            ippStr('na_legal_8.5x14in'),
            ippStr('iso_a5_148x210mm'),
            ippStr('na_index-4x6_4x6in'),
          ],
        },
        {
          tag: 0x44,
          name: 'media-ready',
          values: [ippStr('na_letter_8.5x11in'), ippStr('iso_a4_210x297mm')],
        },
        {
          tag: 0x32,
          name: 'printer-resolution-default',
          values: [ippResolution(300, 300)],
        },
        {
          tag: 0x32,
          name: 'printer-resolution-supported',
          values: [ippResolution(300, 300), ippResolution(600, 600)],
        },
        { tag: 0x44, name: 'pdl-override-supported', values: [ippStr('attempted')] },
        { tag: 0x22, name: 'color-supported', values: [ippBool(match.printer.capabilities.color)] },
        {
          tag: 0x44,
          name: 'print-color-mode-default',
          values: [ippStr(match.printer.capabilities.color ? 'color' : 'monochrome')],
        },
        {
          tag: 0x44,
          name: 'print-color-mode-supported',
          values: match.printer.capabilities.color
            ? [ippStr('color'), ippStr('monochrome')]
            : [ippStr('monochrome')],
        },
        { tag: 0x21, name: 'copies-default', values: [ippInt32(1)] },
        { tag: 0x33, name: 'copies-supported', values: [ippRange(1, 99)] },
        { tag: 0x22, name: 'multiple-document-jobs-supported', values: [ippBool(false)] },
        {
          tag: 0x44,
          name: 'job-creation-attributes-supported',
          values: [
            ippStr('copies'),
            ippStr('orientation-requested'),
            ippStr('sides'),
            ippStr('print-color-mode'),
            ippStr('document-format'),
            ippStr('media'),
          ],
        },
        { tag: 0x44, name: 'sides-default', values: [ippStr('one-sided')] },
        {
          tag: 0x44,
          name: 'sides-supported',
          values: [
            ippStr('one-sided'),
            ippStr('two-sided-long-edge'),
            ippStr('two-sided-short-edge'),
          ],
        },
        { tag: 0x23, name: 'orientation-requested-default', values: [ippInt32(3)] },
        {
          tag: 0x23,
          name: 'orientation-requested-supported',
          values: [ippInt32(3), ippInt32(4)],
        },
        {
          tag: 0x44,
          name: 'compression-supported',
          values: [ippStr('none'), ippStr('gzip')],
        },
        { tag: 0x21, name: 'printer-up-time', values: [ippInt32(Math.floor(process.uptime()))] },
      ];

      const resp = buildIppResponse(
        parsed.versionMajor,
        parsed.versionMinor,
        0x0000,
        parsed.requestId,
        [
          { groupTag: 0x01, attrs: baseOpAttrs },
          { groupTag: 0x04, attrs: printerAttrs },
        ]
      );
      res.status(200).setHeader('Content-Type', 'application/ipp').send(resp);
      return;
    }

      if (parsed.operationId === IPP_OP_VALIDATE_JOB) {
        const resp = buildIppResponse(
          parsed.versionMajor,
          parsed.versionMinor,
          0x0000,
          parsed.requestId,
          [{ groupTag: 0x01, attrs: baseOpAttrs }]
        );
        res.status(200).setHeader('Content-Type', 'application/ipp').send(resp);
        return;
      }

      const extractJobOptions = () => {
        const rawCopies = getIppIntAttr(parsed, 'copies') || 1;
        const copies = Math.max(1, Math.min(99, rawCopies));
        const orientEnum = getIppIntAttr(parsed, 'orientation-requested');
        const orientation: 'portrait' | 'landscape' =
          orientEnum === 4 || orientEnum === 5 ? 'landscape' : 'portrait';
        const sides = getIppStringAttr(parsed, 'sides') || 'one-sided';
        const duplex: 'simplex' | 'long-edge' | 'short-edge' =
          sides === 'two-sided-long-edge'
            ? 'long-edge'
            : sides === 'two-sided-short-edge'
              ? 'short-edge'
              : 'simplex';
        const colorAttr = getIppStringAttr(parsed, 'print-color-mode') || 'color';
        const colorMode: 'color' | 'monochrome' =
          colorAttr === 'monochrome' ? 'monochrome' : 'color';
        const jobName =
          getIppStringAttr(parsed, 'job-name') ||
          getIppStringAttr(parsed, 'document-name') ||
          'External App Print';
        const userName =
          getIppStringAttr(parsed, 'requesting-user-name') || 'External App';
        const mimeType = getIppStringAttr(parsed, 'document-format');
        return {
          copies,
          orientation,
          duplex,
          colorMode,
          jobName: jobName.slice(0, 120),
          userName: userName.slice(0, 48),
          mimeType,
        };
      };

      if (parsed.operationId === IPP_OP_CREATE_JOB) {
        const opts = extractJobOptions();
        const id = nextIppJobId++;
        ippJobs.set(id, {
          id,
          printerKey: match.printerKey,
          ...opts,
          stateCode: 3,
        });
        const resp = buildIppResponse(
          parsed.versionMajor,
          parsed.versionMinor,
          0x0000,
          parsed.requestId,
          [
            { groupTag: 0x01, attrs: baseOpAttrs },
            {
              groupTag: 0x02,
              attrs: [
                { tag: 0x21, name: 'job-id', values: [ippInt32(id)] },
                { tag: 0x45, name: 'job-uri', values: [ippStr(`${printerUri}/${id}`)] },
                { tag: 0x23, name: 'job-state', values: [ippInt32(3)] },
                { tag: 0x44, name: 'job-state-reasons', values: [ippStr('none')] },
              ],
            },
          ]
        );
        res.status(200).setHeader('Content-Type', 'application/ipp').send(resp);
        return;
      }

      if (
        parsed.operationId === IPP_OP_PRINT_JOB ||
        parsed.operationId === IPP_OP_SEND_DOCUMENT
      ) {
        const reqJobId = getIppIntAttr(parsed, 'job-id');
        const pending = reqJobId ? ippJobs.get(reqJobId) : undefined;
        const opts = pending || {
          id: nextIppJobId++,
          printerKey: match.printerKey,
          ...extractJobOptions(),
          stateCode: 5,
        };

        const clientIp = normalizeClientIp(req.ip);
        if (parsed.documentBytes.length > 0) {
          const spool = await writeSpoolPayloadFile(
            parsed.documentBytes,
            getIppStringAttr(parsed, 'document-format') || opts.mimeType,
            opts.jobName
          );
          const cleanName = opts.jobName.includes('.')
            ? opts.jobName
            : `${opts.jobName}.${spool.ext}`;
          const job = enqueueAndDispatchPrintJob({
            printer: match.printer,
            filePath: spool.filePath,
            jobFileId: `ipp:${spool.spoolName}`,
            jobFileName: cleanName,
            jobFileSize: spool.sizeBytes,
            submittedBy: `${opts.userName} · IPP (${clientIp})`,
            copies: opts.copies,
            orientation: opts.orientation,
            duplex: opts.duplex,
            colorMode: opts.colorMode,
            spoolName: spool.spoolName,
            cleanupLocalAfterDispatch:
              match.printer.sourceType !== 'remote-agent-driver',
          });
          opts.printJobId = job.id;
          opts.stateCode = 9;
          ippJobs.set(opts.id, opts);
        }

        const resp = buildIppResponse(
          parsed.versionMajor,
          parsed.versionMinor,
          0x0000,
          parsed.requestId,
          [
            { groupTag: 0x01, attrs: baseOpAttrs },
            {
              groupTag: 0x02,
              attrs: [
                { tag: 0x21, name: 'job-id', values: [ippInt32(opts.id)] },
                { tag: 0x45, name: 'job-uri', values: [ippStr(`${printerUri}/${opts.id}`)] },
                { tag: 0x23, name: 'job-state', values: [ippInt32(opts.stateCode)] },
                { tag: 0x44, name: 'job-state-reasons', values: [ippStr('none')] },
              ],
            },
          ]
        );
        res.status(200).setHeader('Content-Type', 'application/ipp').send(resp);
        return;
      }

      if (parsed.operationId === IPP_OP_GET_JOB_ATTRIBUTES) {
        const reqJobId = getIppIntAttr(parsed, 'job-id') || 0;
        const tracked = ippJobs.get(reqJobId);
        const linkedJob = tracked?.printJobId
          ? state.printJobs.find((j) => j.id === tracked.printJobId)
          : undefined;
        const jobState =
          linkedJob?.status === 'completed'
            ? 9
            : linkedJob?.status === 'failed'
              ? 8
              : linkedJob?.status === 'spooling'
                ? 5
                : tracked?.stateCode ?? 9;

        const resp = buildIppResponse(
          parsed.versionMajor,
          parsed.versionMinor,
          0x0000,
          parsed.requestId,
          [
            { groupTag: 0x01, attrs: baseOpAttrs },
            {
              groupTag: 0x02,
              attrs: [
                { tag: 0x21, name: 'job-id', values: [ippInt32(reqJobId)] },
                { tag: 0x45, name: 'job-uri', values: [ippStr(`${printerUri}/${reqJobId}`)] },
                { tag: 0x23, name: 'job-state', values: [ippInt32(jobState)] },
                { tag: 0x44, name: 'job-state-reasons', values: [ippStr('none')] },
                {
                  tag: 0x42,
                  name: 'job-name',
                  values: [ippStr(tracked?.jobName || 'LocalBridge Print Job')],
                },
              ],
            },
          ]
        );
        res.status(200).setHeader('Content-Type', 'application/ipp').send(resp);
        return;
      }

      if (parsed.operationId === IPP_OP_GET_JOBS) {
        const recent = Array.from(ippJobs.values())
          .filter((j) => j.printerKey === match.printerKey)
          .slice(-10);
        const groups: Array<{ groupTag: number; attrs: IppOutputAttr[] }> = [
          { groupTag: 0x01, attrs: baseOpAttrs },
        ];
        for (const item of recent) {
          const linked = item.printJobId
            ? state.printJobs.find((j) => j.id === item.printJobId)
            : undefined;
          const jobState =
            linked?.status === 'completed'
              ? 9
              : linked?.status === 'failed'
                ? 8
                : linked?.status === 'spooling'
                  ? 5
                  : item.stateCode;
          groups.push({
            groupTag: 0x02,
            attrs: [
              { tag: 0x21, name: 'job-id', values: [ippInt32(item.id)] },
              { tag: 0x45, name: 'job-uri', values: [ippStr(`${printerUri}/${item.id}`)] },
              { tag: 0x23, name: 'job-state', values: [ippInt32(jobState)] },
              { tag: 0x42, name: 'job-name', values: [ippStr(item.jobName)] },
            ],
          });
        }
        const resp = buildIppResponse(
          parsed.versionMajor,
          parsed.versionMinor,
          0x0000,
          parsed.requestId,
          groups
        );
        res.status(200).setHeader('Content-Type', 'application/ipp').send(resp);
        return;
      }

      if (parsed.operationId === IPP_OP_CANCEL_JOB) {
        const reqJobId = getIppIntAttr(parsed, 'job-id') || 0;
        const tracked = ippJobs.get(reqJobId);
        if (tracked) tracked.stateCode = 7; // canceled
        const resp = buildIppResponse(
          parsed.versionMajor,
          parsed.versionMinor,
          0x0000,
          parsed.requestId,
          [{ groupTag: 0x01, attrs: baseOpAttrs }]
        );
        res.status(200).setHeader('Content-Type', 'application/ipp').send(resp);
        return;
      }

      const unsupported = buildIppResponse(
        parsed.versionMajor,
        parsed.versionMinor,
        0x0501, // server-error-operation-not-supported
        parsed.requestId,
        [{ groupTag: 0x01, attrs: baseOpAttrs }]
      );
      res.status(200).setHeader('Content-Type', 'application/ipp').send(unsupported);
  };

  app.get('/ipp/printers/:token', (req, res) => {
    const match = findPrinterByGatewayToken(req.params.token);
    handleIppGet(
      req,
      res,
      match ? { ...match, token: req.params.token } : null
    );
  });

  app.post(
    '/ipp/printers/:token',
    express.raw({ type: '*/*', limit: '256mb' }),
    async (req, res) => {
      const match = findPrinterByGatewayToken(req.params.token);
      await handleIppPost(
        req,
        res,
        match ? { ...match, token: req.params.token } : null
      );
    }
  );

  app.get('/ipp/print', (req, res) => {
    handleIppGet(req, res, resolveDefaultGatewayPrinter());
  });

  app.post(
    '/ipp/print',
    express.raw({ type: '*/*', limit: '256mb' }),
    async (req, res) => {
      await handleIppPost(req, res, resolveDefaultGatewayPrinter());
    }
  );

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
    let spoolName: string | undefined;
    let cleanupLocalAfterDispatch = false;

    if (hostShareId && hostRelativePath) {
      const found = findShareById(hostShareId);
      if (!found) {
        res.status(404).json({ error: 'Shared folder not found.' });
        return;
      }

      if (found.share.sourceKind === 'remote-agent') {
        if (!found.agent || found.agent.ws.readyState !== WebSocket.OPEN) {
          res.status(503).json({
            error: `Share PC "${found.share.machineName || 'workstation'}" is currently offline.`,
          });
          return;
        }
        try {
          const cleanRelPath = normalizeRelativePath(hostRelativePath);
          const remoteName = path.basename(cleanRelPath) || 'print-file.bin';
          const fetched = await fetchRemoteShareFileToSpool(
            found.agent,
            found.share,
            cleanRelPath,
            remoteName
          );
          filePath = fetched.filePath;
          spoolName = fetched.spoolName;
          jobFileName = remoteName;
          jobFileSize = fetched.sizeBytes;
          jobFileId = `host:${found.share.id}:${cleanRelPath}`;
          cleanupLocalAfterDispatch = printer.sourceType !== 'remote-agent-driver';
        } catch (err) {
          res.status(404).json({
            error: err instanceof Error ? err.message : 'Remote file could not be fetched for printing.',
          });
          return;
        }
      } else {
        try {
          const resolved = await resolveHostShareTarget(found.share, hostRelativePath, 'file');
          filePath = resolved.targetReal;
          jobFileName = path.basename(resolved.targetReal);
          jobFileSize = resolved.stat.size;
          jobFileId = `host:${found.share.id}:${resolved.cleanRelativePath}`;
          hostOrigin = { shareId: found.share.id, relativePath: resolved.cleanRelativePath };
        } catch (err) {
          res.status(404).json({
            error: err instanceof Error ? err.message : 'Host file not found.',
          });
          return;
        }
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

    const job = enqueueAndDispatchPrintJob({
      printer,
      filePath,
      jobFileId,
      jobFileName,
      jobFileSize,
      submittedBy,
      copies,
      orientation,
      duplex,
      colorMode,
      hostOrigin,
      spoolName,
      cleanupLocalAfterDispatch,
    });

    res.status(201).json({ job });
  });

  const resolveAgentServerUrl = (req: express.Request): string => {
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const pinnedIp = state.security.fixedLocalIp?.trim();
    const fallbackLan = getLanInterfaceCandidatesSync(pinnedIp)[0]?.address;
    const reqHost = req.headers.host || `localhost:${PORT}`;
    if (pinnedIp && net.isIPv4(pinnedIp)) {
      return `${protocol}://${pinnedIp}:${PORT}`;
    }
    if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqHost)) {
      return `${protocol}://${fallbackLan || '192.168.1.250'}:${PORT}`;
    }
    return `${protocol}://${reqHost}`;
  };

  // Remote Workstation Print Bridge script download, Windows background setup & pairing token
  app.get('/api/agent/script', (req, res) => {
    const bearer = getBearerToken(req);
    if (!isRequestAuthenticated(req) && !verifyAgentAuth(bearer, state.security)) {
      res.status(401).json({ error: 'Authentication or pairing token required.' });
      return;
    }
    const resolvedServerUrl = resolveAgentServerUrl(req);
    const script = generatePrintAgentScript(resolvedServerUrl);
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="localbridge-print-agent.mjs"'
    );
    res.send(script);
  });

  app.get('/api/agent/windows-setup', requireAuth, (req, res) => {
    const resolvedServerUrl = resolveAgentServerUrl(req);
    const rawToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const pairingToken = rawToken.replace(/[^a-zA-Z0-9._-]/g, '');
    const rawShare = typeof req.query.share === 'string' ? [req.query.share] : [];
    const content = generateWindowsAgentSetupScript({
      serverUrl: resolvedServerUrl,
      pairingToken: pairingToken || undefined,
      extraShares: rawShare,
    });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="localbridge-agent-setup-windows.bat"'
    );
    res.send(content);
  });

  app.post('/api/agent/token', requireAuth, (_req, res) => {
    const token = issueAgentPairingToken();
    res.json({ token });
  });

  const getResourcesRoots = (): string[] => {
    const roots: string[] = [];
    const envRes = (process.env.LOCALBRIDGE_RESOURCES_DIR || '').trim();
    if (envRes) roots.push(path.resolve(envRes));
    roots.push(MODULE_DIR);
    if (path.resolve(process.cwd()) !== path.resolve(MODULE_DIR)) {
      roots.push(path.resolve(process.cwd()));
    }
    return roots;
  };

  const resolvePrebuiltWindowsAgentExe = (): string | null => {
    for (const root of getResourcesRoots()) {
      const dirs = [
        path.resolve(root, 'windows-print-agent', 'release'),
        path.resolve(root, 'desktop', 'release'),
      ];
      for (const dir of dirs) {
        try {
          if (!fs.existsSync(dir)) continue;
          const matches = fs
            .readdirSync(dir)
            .filter(
              (f) =>
                f.toLowerCase().endsWith('.exe') &&
                /print[-_]?agent/i.test(f)
            )
            .sort()
            .reverse();
          for (const fileName of matches) {
            const fullPath = path.resolve(dir, fileName);
            if (fs.statSync(fullPath).isFile()) {
              return fullPath;
            }
          }
        } catch {
          // skip unreadable directory
        }
      }
    }
    return null;
  };

  const getLocalWindowsAgentExeSummary = () => {
    const exePath = resolvePrebuiltWindowsAgentExe();
    return {
      path: exePath,
      exists: Boolean(exePath),
      sizeBytes: exePath ? fs.statSync(exePath).size : 0,
      filename: exePath
        ? path.basename(exePath)
        : `DragonGroup-LocalBridge-PrintAgent-${getCurrentAppVersion()}-win-x64-Setup.exe`,
    };
  };

  app.get('/api/agent/windows-exe-status', requireAuthOrAgent, async (_req, res) => {
    const localExe = getLocalWindowsAgentExeSummary();
    try {
      const resolution = await resolveWindowsAgentExeStatus(
        githubTokenProvider,
        {
          exists: localExe.exists,
          sizeBytes: localExe.sizeBytes,
          filename: localExe.filename,
        }
      );
      res.json({
        ...resolution.info,
        hostVersion: getCurrentAppVersion(),
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to check Windows Print Agent (.exe) availability.',
      });
    }
  });

  app.get('/api/agent/windows-exe', requireAuthOrAgent, async (_req, res) => {
    const localExe = getLocalWindowsAgentExeSummary();
    try {
      const resolution = await resolveWindowsAgentExeStatus(
        githubTokenProvider,
        {
          exists: localExe.exists,
          sizeBytes: localExe.sizeBytes,
          filename: localExe.filename,
        }
      );
      if (resolution.downloadUrl) {
        const fetched = await fetchRemoteWindowsAgentExeFile(githubTokenProvider);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${fetched.filename.replace(/"/g, '')}"`
        );
        res.setHeader('Content-Length', String(fetched.sizeBytes));
        sendFileAllowDotfiles(res, fetched.filePath);
        return;
      }
      if (localExe.path) {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${localExe.filename.replace(/"/g, '')}"`
        );
        sendFileAllowDotfiles(res, localExe.path);
        return;
      }
      res.status(404).json({ error: resolution.info.detail });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to download Windows Print Agent (.exe).',
      });
    }
  });

  const resolveBundledPath = (segments: string[], checkOverlay = false): string | null => {
    const candidates: string[] = [];
    if (checkOverlay) {
      candidates.push(path.resolve(UPDATES_DIR, 'live-overlay', ...segments));
    }
    for (const root of getResourcesRoots()) {
      candidates.push(path.resolve(root, ...segments));
    }
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  };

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
    let resolved: string | null = null;
    for (const root of getResourcesRoots()) {
      const installersDir = path.resolve(root, 'installers');
      const candidate = path.resolve(installersDir, entry.file);
      if (candidate.startsWith(installersDir + path.sep) && fs.existsSync(candidate)) {
        resolved = candidate;
        break;
      }
    }
    if (!resolved) {
      res.status(404).json({ error: 'Installer file not found on host.' });
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${entry.downloadName}"`
    );
    sendFileAllowDotfiles(res, resolved);
  });

  app.get('/api/docs/guide', requireAuth, (req, res) => {
    const docQuery = typeof req.query.doc === 'string' ? req.query.doc : '';
    if (docQuery !== 'airprint' && !isLocalHostAddress(req.ip)) {
      res.status(403).json({
        error: 'Only the Main Host desktop can access internal host setup manuals.',
      });
      return;
    }
    const docType =
      docQuery === 'airprint'
        ? 'APPLE_AIRPRINT_GUIDE.md'
        : docQuery === 'manual'
          ? 'USER_MANUAL.md'
          : 'USER_GUIDE.md';
    const guidePath =
      resolveBundledPath([docType], true) ||
      resolveBundledPath(['USER_GUIDE.md'], true) ||
      resolveBundledPath(['USER_MANUAL.md'], true);
    if (!guidePath) {
      res.status(404).json({ error: 'Guide document not found.' });
      return;
    }
    const downloadName = path.basename(guidePath);
    if (req.query.download === '1') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    } else {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    }
    sendFileAllowDotfiles(res, guidePath);
  });

  function resolvePrebuiltAndroidApk(): string | null {
    const candidates: string[] = [];
    for (const root of getResourcesRoots()) {
      candidates.push(
        path.resolve(root, 'flutter_app', 'DragonGroup-LocalBridge-LAN.apk'),
        path.resolve(
          root,
          'flutter_app',
          'build',
          'app',
          'outputs',
          'flutter-apk',
          'app-release.apk'
        )
      );
    }
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    return null;
  }

  function getLocalApkSummary() {
    const apkPath = resolvePrebuiltAndroidApk();
    return {
      path: apkPath,
      exists: Boolean(apkPath),
      sizeBytes: apkPath ? fs.statSync(apkPath).size : 0,
      filename: 'DragonGroup-LocalBridge-LAN.apk',
    };
  }

  app.get('/api/mobile-app/status', requireAuth, (_req, res) => {
    const flutterDir = resolveBundledPath(['flutter_app']);
    const localApk = getLocalApkSummary();
    res.json({
      hasSourceBundle: Boolean(flutterDir),
      apkReady: localApk.exists,
      apkSizeBytes: localApk.sizeBytes,
      apkFilename: localApk.filename,
      bundleFilename: 'DragonGroup-LocalBridge-Android.zip',
      appVersion: getCurrentAppVersion(),
    });
  });

  app.get('/api/mobile-app/update-check', requireAuth, async (req, res) => {
    const currentVersion =
      typeof req.query.currentVersion === 'string' ? req.query.currentVersion : undefined;
    const localApk = getLocalApkSummary();
    try {
      const resolution = await resolveMobileApkUpdate(
        currentVersion,
        githubTokenProvider,
        {
          exists: localApk.exists,
          sizeBytes: localApk.sizeBytes,
          filename: localApk.filename,
        }
      );
      res.json(resolution.info);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to check Android APK updates.',
      });
    }
  });

  app.get('/api/mobile-app/remote-apk', requireAuth, async (_req, res) => {
    const localApk = getLocalApkSummary();
    try {
      const resolution = await resolveMobileApkUpdate(
        undefined,
        githubTokenProvider,
        {
          exists: localApk.exists,
          sizeBytes: localApk.sizeBytes,
          filename: localApk.filename,
        }
      );
      if (resolution.downloadUrl) {
        const fetched = await fetchRemoteMobileApkFile(githubTokenProvider);
        res.setHeader('Content-Type', 'application/vnd.android.package-archive');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${fetched.filename.replace(/"/g, '')}"`
        );
        res.setHeader('Content-Length', String(fetched.sizeBytes));
        sendFileAllowDotfiles(res, fetched.filePath);
        return;
      }
      if (localApk.path) {
        res.setHeader('Content-Type', 'application/vnd.android.package-archive');
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="DragonGroup-LocalBridge-LAN.apk"'
        );
        sendFileAllowDotfiles(res, localApk.path);
        return;
      }
      res.status(404).json({ error: resolution.info.detail });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to fetch remote APK from GitHub.',
      });
    }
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
    sendFileAllowDotfiles(res, apkPath);
  });

  app.get('/api/mobile-app/download', requireAuth, (_req, res) => {
    const flutterDir = resolveBundledPath(['flutter_app']);
    if (!flutterDir) {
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
  let loopbackHttpServer: http.Server | null = null;
  let ipp631HttpServer: http.Server | null = null;
  let wss: WebSocketServer | null = null;
  let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  let printerScanInterval: ReturnType<typeof setInterval> | null = null;
  let updateCheckInterval: ReturnType<typeof setInterval> | null = null;
  let bindWatchInterval: ReturnType<typeof setInterval> | null = null;
  let shuttingDown = false;
  let bindReconcileInFlight = false;
  let isRefreshingPrinters = false;

  const computePrinterSignature = (printers: PrinterTarget[]): string =>
    `${osSpoolerAvailable}|${osSpoolerMessage}|${printers
      .map(
        (p) =>
          `${p.id}:${p.name}:${p.status}:${p.driverDetail || ''}:${Boolean(p.gateway?.rawEnabled)}:${p.gateway?.rawPort || ''}`
      )
      .join('|')}`;

  let lastPrinterSignature = computePrinterSignature(buildAllPrinters());

  const runPrinterAutoScan = async () => {
    if (isRefreshingPrinters) return;
    isRefreshingPrinters = true;
    try {
      await refreshPrinters();
      await syncRawGatewayListeners();
      await syncMdnsServices();
      const printers = buildAllPrinters();
      const nextSig = computePrinterSignature(printers);
      if (nextSig !== lastPrinterSignature) {
        lastPrinterSignature = nextSig;
        broadcast({ type: 'printers:updated', printers });
        podBridge?.syncPrinters();
      }
    } catch {
      // ignore transient OS spooler scan errors
    } finally {
      isRefreshingPrinters = false;
    }
  };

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
    if (
      !current.canAutoUpdate &&
      current.installMode !== 'packaged' &&
      current.installMode !== 'archive'
    ) {
      res.status(400).json({
        error: 'Automatic update is not configured for this installation.',
      });
      return;
    }
    if (
      current.state === 'pulling' ||
      current.state === 'downloading' ||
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
        shuttingDown = true;
        reconcileBindModeFn = null;
        podBridge?.stop();
        rawGatewayManager.stopAll();
        mdnsResponder.stop();
        if (heartbeatInterval) clearInterval(heartbeatInterval);
        if (printerScanInterval) clearInterval(printerScanInterval);
        if (updateCheckInterval) clearInterval(updateCheckInterval);
        if (bindWatchInterval) clearInterval(bindWatchInterval);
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
            if (loopbackHttpServer) {
              try {
                loopbackHttpServer.close();
              } catch {
                // ignore
              }
              loopbackHttpServer = null;
            }
            if (ipp631HttpServer) {
              try {
                ipp631HttpServer.close();
              } catch {
                // ignore
              }
              ipp631HttpServer = null;
              ippPort631Active = false;
            }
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

  // Vite dev middleware or static production build (supports packaged bundle + live-overlay updates + dotfile-prefixed paths like .config / .mount_*)
  const webRootInfo = resolveVerifiedWebRoot();
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd) {
    if (webRootInfo.overlayInvalidReason) {
      console.warn(
        `[Web Root] Ignored incomplete live-overlay (${webRootInfo.overlayInvalidReason}); using fallback bundle.`
      );
    }

    let activeWebRoot: VerifiedWebRootResult = webRootInfo;
    let cachedIndexHtml: Buffer | null = null;
    const isValidHtmlBuffer = (buf: Buffer | null): buf is Buffer => {
      if (!buf || buf.length < 40) return false;
      const snippet = buf.subarray(0, Math.min(buf.length, 4096)).toString('utf8');
      return /<(html|!doctype|div)/i.test(snippet);
    };

    if (activeWebRoot.indexHtmlPath) {
      try {
        const initialBuf = fs.readFileSync(activeWebRoot.indexHtmlPath);
        if (isValidHtmlBuffer(initialBuf)) {
          cachedIndexHtml = initialBuf;
        }
      } catch (err) {
        console.warn(
          `[Web Root] Could not preload ${activeWebRoot.indexHtmlPath}:`,
          err instanceof Error ? err.message : err
        );
      }
    }

    const buildRecoveryHtml = (reason: string) =>
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DragonGroup LocalBridge LAN — Recovering</title></head><body style="font-family:sans-serif;background:#060B18;color:#e2e8f0;padding:32px;margin:0"><h2 style="margin-top:0">DragonGroup LocalBridge LAN — Web UI Recovering</h2><p>The LAN backend API is running on ${HOST_HOSTNAME}:${PORT}, but the web UI bundle could not be served right now.</p><p style="color:#94a3b8;font-size:13px">${reason.replace(/[<>&"']/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[ch] || ch))}</p><p>Try reloading in a few seconds, or restart/reinstall DragonGroup LocalBridge LAN on the host machine.</p></body></html>`;

    const sendSpaIndexHtml = async (res: express.Response): Promise<void> => {
      const triedPaths = new Set<string>();

      const tryReadCandidate = async (htmlPath: string | null): Promise<Buffer | null> => {
        if (!htmlPath || triedPaths.has(htmlPath)) return null;
        triedPaths.add(htmlPath);
        try {
          const buf = await fs.promises.readFile(htmlPath);
          if (isValidHtmlBuffer(buf)) {
            return buf;
          }
        } catch {
          // Fall through to re-probing fallback roots / in-memory backup
        }
        return null;
      };

      // 1. Direct read of active verified index.html (bypasses Express send dotfile/path edge cases)
      let htmlBuf = await tryReadCandidate(activeWebRoot.indexHtmlPath);

      // 2. Re-probe fallback web bundle candidates if active index.html became unreadable
      if (!htmlBuf) {
        const refreshed = resolveVerifiedWebRoot();
        activeWebRoot = refreshed;
        htmlBuf = await tryReadCandidate(refreshed.indexHtmlPath);
        if (!htmlBuf) {
          for (const candidate of refreshed.candidatesChecked) {
            if (!candidate.valid) continue;
            const candidateHtml = path.resolve(candidate.dir, 'index.html');
            htmlBuf = await tryReadCandidate(candidateHtml);
            if (htmlBuf) break;
          }
        }
      }

      if (htmlBuf) {
        cachedIndexHtml = htmlBuf;
        res
          .status(200)
          .set('Content-Type', 'text/html; charset=utf-8')
          .set('Cache-Control', 'no-store')
          .send(htmlBuf);
        return;
      }

      // 3. Startup in-memory snapshot fallback if disk read transiently fails (e.g. AppImage remount)
      if (isValidHtmlBuffer(cachedIndexHtml)) {
        res
          .status(200)
          .set('Content-Type', 'text/html; charset=utf-8')
          .set('Cache-Control', 'no-store')
          .send(cachedIndexHtml);
        return;
      }

      // 4. Styled 503 recovery page (never fall through to raw Express finalhandler Not Found)
      res
        .status(503)
        .set('Content-Type', 'text/html; charset=utf-8')
        .set('Cache-Control', 'no-store')
        .send(
          buildRecoveryHtml(
            activeWebRoot.distDir
              ? `Could not read index.html from ${activeWebRoot.distDir}.`
              : 'No valid dist/index.html bundle was found on host.'
          )
        );
    };

    if (activeWebRoot.distDir && activeWebRoot.indexHtmlPath) {
      const resolvedDistDir = activeWebRoot.distDir;
      console.log(`[Web Root] Serving production UI from ${resolvedDistDir}`);
      const staticMiddleware = express.static(resolvedDistDir, {
        dotfiles: 'allow',
        index: false,
      });

      // Serve root & index.html directly via fs.promises.readFile so Express/send can never emit raw Not Found
      app.get(['/', '/index.html'], async (_req, res) => {
        await sendSpaIndexHtml(res);
      });

      // Guard static middleware errors so send failures never bubble to finalhandler as raw Not Found
      app.use((req, res, next) => {
        if (req.path.startsWith('/api/') || req.path.startsWith('/ipp/')) {
          next();
          return;
        }
        staticMiddleware(req, res, (err) => {
          if (!err) {
            next();
            return;
          }
          console.warn(
            `[Web Root] Static serve error for ${req.path}:`,
            err instanceof Error ? err.message : err
          );
          if (req.method === 'GET' && !res.headersSent) {
            const hasExt = path.extname(req.path).length > 0;
            if (!hasExt) {
              void sendSpaIndexHtml(res);
              return;
            }
            res.status(404).json({ error: 'Static asset could not be served from host bundle.' });
            return;
          }
          next();
        });
      });

      app.get('*', async (req, res, next) => {
        if (req.path.startsWith('/api/') || req.path.startsWith('/ipp/')) {
          next();
          return;
        }
        await sendSpaIndexHtml(res);
      });
    } else {
      console.error(
        '[Web Root] No valid production dist/index.html found. Candidates checked:',
        activeWebRoot.candidatesChecked
      );
      app.get('*', async (req, res, next) => {
        if (req.path.startsWith('/api/') || req.path.startsWith('/ipp/')) {
          next();
          return;
        }
        await sendSpaIndexHtml(res);
      });
    }
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, host: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer = http.createServer(app);
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 120_000;
  wss = new WebSocketServer({ noServer: true });

  const attachWsUpgrade = (srv: http.Server) => {
    srv.on('upgrade', (request, socket, head) => {
      try {
        const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname;
        if (pathname !== '/ws' || !wss) {
          socket.destroy();
          return;
        }
        wss.handleUpgrade(request, socket, head, (wsClient) => {
          wss?.emit('connection', wsClient, request);
        });
      } catch {
        socket.destroy();
      }
    });
  };
  attachWsUpgrade(httpServer);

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
      bridgedShares: [],
      remoteBrowseEnabled: true,
    };

    const parseAgentShares = (rawList: unknown, machineName: string): HostShare[] => {
      if (!Array.isArray(rawList)) return [];
      const out: HostShare[] = [];
      for (const item of rawList as AgentShareSpec[]) {
        if (!item || typeof item.id !== 'string' || typeof item.rootPath !== 'string') continue;
        out.push({
          id: item.id.slice(0, 80),
          label:
            typeof item.label === 'string' && item.label.trim()
              ? item.label.trim().slice(0, 80)
              : path.basename(item.rootPath) || item.rootPath,
          rootPath: item.rootPath,
          addedByDevice: machineName,
          createdAt:
            typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
          exists: item.exists !== false,
          sourceKind: 'remote-agent',
          machineName,
          agentClientId: clientId,
          managedByAgent: true,
        });
      }
      return out;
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
        session.agentProtocolVersion =
          typeof parsed.protocolVersion === 'number' && parsed.protocolVersion >= 1
            ? Math.floor(parsed.protocolVersion)
            : 1;
        session.deviceName =
          typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
            ? parsed.deviceName.trim().slice(0, 48)
            : `Bridge-${ipAddress}`;
        session.osLabel =
          typeof parsed.osLabel === 'string' && parsed.osLabel.trim()
            ? parsed.osLabel.trim().slice(0, 32)
            : 'Print Bridge';
        session.remoteBrowseEnabled = parsed.remoteBrowseEnabled !== false;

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

        session.bridgedShares = parseAgentShares(parsed.shares, session.deviceName);

        await syncRawGatewayListeners();
        await syncMdnsServices();
        broadcast({ type: 'devices:updated', devices: buildConnectedDevices() });
        broadcast({ type: 'printers:updated', printers: buildAllPrinters() });
        broadcast({ type: 'host-shares:updated', hostShares: buildHostSharesWithStatus() });
        podBridge?.syncPrinters();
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
        await syncRawGatewayListeners();
        await syncMdnsServices();
        broadcast({ type: 'printers:updated', printers: buildAllPrinters() });
        podBridge?.syncPrinters();
        return;
      }

      if (msgType === 'bridge:shares' && session.kind === 'print-bridge') {
        session.remoteBrowseEnabled = parsed.remoteBrowseEnabled !== false;
        session.bridgedShares = parseAgentShares(parsed.shares, session.deviceName);
        broadcast({ type: 'host-shares:updated', hostShares: buildHostSharesWithStatus() });
        return;
      }

      if (
        (msgType === 'bridge:fs_browse_result' || msgType === 'bridge:share_browse_result') &&
        session.kind === 'print-bridge'
      ) {
        const requestId = typeof parsed.requestId === 'string' ? parsed.requestId : '';
        const pending = pendingBridgeRpc.get(requestId);
        if (pending) {
          clearTimeout(pending.timer);
          pendingBridgeRpc.delete(requestId);
          if (parsed.ok) {
            pending.resolve(parsed.data);
          } else {
            pending.reject(
              new Error(
                typeof parsed.error === 'string'
                  ? parsed.error
                  : 'Remote workstation request failed.'
              )
            );
          }
        }
        return;
      }

      if (msgType === 'bridge:share_fetch_chunk' && session.kind === 'print-bridge') {
        const requestId = typeof parsed.requestId === 'string' ? parsed.requestId : '';
        const pending = pendingFileRelays.get(requestId);
        if (pending) {
          clearTimeout(pending.timer);
          pending.timer = setTimeout(() => {
            pendingFileRelays.delete(requestId);
            const timeoutErr = new Error(
              `Timed out receiving file chunks from ${pending.agentDeviceName}.`
            );
            if (pending.wsStream) {
              pending.wsStream.destroy(timeoutErr);
            } else {
              pending.onError(timeoutErr);
            }
          }, pending.timeoutMs);

          if (!pending.wsStream) {
            const pt = new PassThrough();
            pending.wsStream = pt;
            const totalLen =
              typeof parsed.totalBytes === 'number' && Number.isFinite(parsed.totalBytes)
                ? String(parsed.totalBytes)
                : undefined;
            pending.onStream(pt, totalLen, () => {});
          }

          if (typeof parsed.dataB64 === 'string' && parsed.dataB64.length > 0) {
            try {
              const buf = Buffer.from(parsed.dataB64, 'base64');
              pending.wsStream.write(buf);
            } catch (chunkErr) {
              clearTimeout(pending.timer);
              pendingFileRelays.delete(requestId);
              pending.wsStream.destroy(
                chunkErr instanceof Error ? chunkErr : new Error('Invalid chunk encoding.')
              );
            }
          }
        }
        return;
      }

      if (msgType === 'bridge:share_fetch_end' && session.kind === 'print-bridge') {
        const requestId = typeof parsed.requestId === 'string' ? parsed.requestId : '';
        const pending = pendingFileRelays.get(requestId);
        if (pending) {
          clearTimeout(pending.timer);
          pendingFileRelays.delete(requestId);
          if (!pending.wsStream) {
            const pt = new PassThrough();
            pending.wsStream = pt;
            pending.onStream(pt, '0', () => {});
            pt.end();
          } else {
            pending.wsStream.end();
          }
        }
        return;
      }

      if (msgType === 'bridge:share_fetch_error' && session.kind === 'print-bridge') {
        const requestId = typeof parsed.requestId === 'string' ? parsed.requestId : '';
        const pending = pendingFileRelays.get(requestId);
        if (pending) {
          clearTimeout(pending.timer);
          pendingFileRelays.delete(requestId);
          const err = new Error(
            typeof parsed.error === 'string'
              ? parsed.error
              : 'Remote workstation failed to read shared file.'
          );
          if (pending.wsStream) {
            pending.wsStream.destroy(err);
          } else {
            pending.onError(err);
          }
        }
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
          void syncMdnsServices();
          broadcast({ type: 'printers:updated', printers: buildAllPrinters() });
          broadcast({ type: 'host-shares:updated', hostShares: buildHostSharesWithStatus() });
          podBridge?.syncPrinters();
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

  // Automatic 15s OS printer rescan & live LAN broadcast
  printerScanInterval = setInterval(() => {
    void runPrinterAutoScan();
  }, 15_000);

  // Automatic periodic GitHub update check (5s after boot, then every 15 minutes)
  const initialUpdateTimer = setTimeout(() => {
    void checkForGitHubUpdates(broadcastUpdateStatus, githubTokenProvider);
  }, 5_000);
  updateCheckInterval = setInterval(() => {
    void checkForGitHubUpdates(broadcastUpdateStatus, githubTokenProvider);
  }, 15 * 60_000);

  const startOptionalIpp631Listener = (bindAddress: string) => {
    if (PORT === 631 || ipp631HttpServer) return;
    try {
      const mirror = http.createServer(app);
      mirror.requestTimeout = 0;
      mirror.headersTimeout = 120_000;
      mirror.on('error', () => {
        ippPort631Active = false;
        if (ipp631HttpServer === mirror) ipp631HttpServer = null;
      });
      mirror.listen(631, bindAddress, () => {
        ippPort631Active = true;
        console.log(`Optional AirPrint/IPP listener active on http://${bindAddress}:631`);
      });
      ipp631HttpServer = mirror;
    } catch {
      ippPort631Active = false;
    }
  };

  const closeServerQuietly = (srv: http.Server | null, timeoutMs = 800): Promise<void> =>
    new Promise((resolve) => {
      if (!srv) {
        resolve();
        return;
      }
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          if (typeof srv.closeAllConnections === 'function') {
            srv.closeAllConnections();
          }
        } catch {
          // ignore
        }
        finish();
      }, timeoutMs);
      try {
        srv.close(() => {
          clearTimeout(timer);
          finish();
        });
        if (typeof srv.closeIdleConnections === 'function') {
          srv.closeIdleConnections();
        }
      } catch {
        clearTimeout(timer);
        finish();
      }
    });

  const bindListenersToTarget = async (
    desiredBindHost: string,
    warningOnFallback?: string
  ): Promise<void> => {
    const oldPrimary = httpServer;
    const oldLoopback = loopbackHttpServer;
    const oldIpp = ipp631HttpServer;
    loopbackHttpServer = null;
    ipp631HttpServer = null;
    ippPort631Active = false;

    if (oldPrimary && oldPrimary.listening) {
      await Promise.all([
        closeServerQuietly(oldPrimary, 700),
        closeServerQuietly(oldLoopback, 400),
        closeServerQuietly(oldIpp, 400),
      ]);
      httpServer = http.createServer(app);
      httpServer.requestTimeout = 0;
      httpServer.headersTimeout = 120_000;
      attachWsUpgrade(httpServer);
    }

    const primaryServer = httpServer!;

    if (desiredBindHost !== '0.0.0.0') {
      await new Promise<void>((resolve) => {
        let resolved = false;
        const finish = () => {
          if (!resolved) {
            resolved = true;
            resolve();
          }
        };

        const onPrimaryError = (err: NodeJS.ErrnoException) => {
          console.warn(
            `Strict bind to ${desiredBindHost}:${PORT} failed (${err.message}); falling back to 0.0.0.0`
          );
          activeBindHost = '0.0.0.0';
          activeBindWarning = `Could not bind strictly to ${desiredBindHost}:${PORT} (${err.code || err.message}). Listening on 0.0.0.0 instead.`;
          primaryServer.listen(PORT, '0.0.0.0', () => {
            console.log(`LocalBridge LAN listening on http://0.0.0.0:${PORT}`);
            startOptionalIpp631Listener('0.0.0.0');
            finish();
          });
        };

        primaryServer.once('error', onPrimaryError);
        primaryServer.listen(PORT, desiredBindHost, () => {
          primaryServer.removeListener('error', onPrimaryError);
          activeBindHost = desiredBindHost;
          activeBindWarning = undefined;
          console.log(`LocalBridge LAN strictly bound to http://${desiredBindHost}:${PORT}`);
          // Keep 127.0.0.1 reachable so the Electron desktop window continues operating locally
          const loopback = http.createServer(app);
          loopback.requestTimeout = 0;
          loopback.headersTimeout = 120_000;
          attachWsUpgrade(loopback);
          loopback.on('error', (err) => {
            console.warn('Loopback companion listener warning:', err.message);
          });
          loopback.listen(PORT, '127.0.0.1');
          loopbackHttpServer = loopback;
          startOptionalIpp631Listener(desiredBindHost);
          finish();
        });
      });
      return;
    }

    await new Promise<void>((resolve) => {
      activeBindHost = '0.0.0.0';
      activeBindWarning = warningOnFallback;
      primaryServer.listen(PORT, '0.0.0.0', () => {
        console.log(`LocalBridge LAN listening on http://0.0.0.0:${PORT}`);
        if (warningOnFallback) console.warn('[Fixed IP Bind]', warningOnFallback);
        startOptionalIpp631Listener('0.0.0.0');
        resolve();
      });
    });
  };

  const reconcileBindMode = async (reason: string): Promise<void> => {
    if (shuttingDown || bindReconcileInFlight) return;
    bindReconcileInFlight = true;
    try {
      const pinnedBindIp =
        state.security.strictBindFixedIp && state.security.fixedLocalIp
          ? state.security.fixedLocalIp.trim()
          : '';
      const hasPinnedOnNic = Boolean(
        pinnedBindIp &&
          getLanInterfaceCandidatesSync(pinnedBindIp).some((c) => c.address === pinnedBindIp)
      );
      const desiredBindHost = pinnedBindIp && hasPinnedOnNic ? pinnedBindIp : '0.0.0.0';
      const desiredWarning =
        pinnedBindIp && !hasPinnedOnNic
          ? `Strict bind requested for ${pinnedBindIp}, which is not assigned on any local adapter right now. Listening on 0.0.0.0 instead.`
          : undefined;

      const isPrimaryListening = Boolean(httpServer?.listening);
      if (isPrimaryListening && activeBindHost === desiredBindHost) {
        if (activeBindWarning !== desiredWarning) {
          activeBindWarning = desiredWarning;
          await syncMdnsServices();
          broadcastSecurityUpdated();
        }
        return;
      }

      if (reason !== 'startup') {
        console.log(
          `[Fixed IP Reconcile:${reason}] Transitioning bind from ${isPrimaryListening ? activeBindHost : 'stopped'} -> ${desiredBindHost}`
        );
      }

      await bindListenersToTarget(desiredBindHost, desiredWarning);

      if (reason !== 'startup') {
        await syncMdnsServices();
        broadcastSecurityUpdated();
      }
    } catch (err) {
      console.warn('[Fixed IP Reconcile] Warning:', err instanceof Error ? err.message : err);
    } finally {
      bindReconcileInFlight = false;
    }
  };

  reconcileBindModeFn = reconcileBindMode;

  await reconcileBindMode('startup');

  podBridge = startPodCloudBridge({
    getLanUrl: getPreferredLanUrl,
    getPrinters: buildAllPrinters,
    resolveSpoolPath,
    dispatchBarcodePdf: ({
      printer,
      filePath,
      spoolName,
      fileName,
      fileSizeBytes,
      copies,
      orientation,
      paperWidthMm,
      paperHeightMm,
      submittedBy,
    }) => {
      enqueueAndDispatchPrintJob({
        printer,
        filePath,
        jobFileId: `pod:${spoolName}`,
        jobFileName: fileName,
        jobFileSize: fileSizeBytes,
        submittedBy,
        copies,
        orientation,
        duplex: 'simplex',
        colorMode: 'monochrome',
        paperWidthMm,
        paperHeightMm,
        spoolName,
        cleanupLocalAfterDispatch: true,
      });
    },
  });

  // Watch network interfaces every 5s so Strict Bind automatically locks onto 192.168.1.250 once Wi-Fi connects
  bindWatchInterval = setInterval(() => {
    void reconcileBindMode('adapter-watch');
  }, 5_000);

  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    reconcileBindModeFn = null;
    console.log(`Received ${signal}; flushing workspace state and closing listeners cleanly...`);
    try {
      saveState(state);
    } catch {
      // ignore flush failure
    }
    podBridge?.stop();
    rawGatewayManager.stopAll();
    mdnsResponder.stop();
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    if (printerScanInterval) clearInterval(printerScanInterval);
    clearTimeout(initialUpdateTimer);
    if (updateCheckInterval) clearInterval(updateCheckInterval);
    if (bindWatchInterval) clearInterval(bindWatchInterval);
    for (const s of sessions.values()) {
      try {
        s.ws.close(1001, 'Host shutting down');
      } catch {
        // ignore
      }
    }
    void Promise.all([
      closeServerQuietly(httpServer, 800),
      closeServerQuietly(loopbackHttpServer, 400),
      closeServerQuietly(ipp631HttpServer, 400),
    ]).finally(() => {
      process.exit(0);
    });
  };

  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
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
