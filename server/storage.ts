import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  FileCategory,
  HostShare,
  PrintJob,
  PrinterTarget,
  SharedFile,
  SharedTextItem,
} from '../src/types.ts';

export const DEFAULT_FIXED_LOCAL_IP = '192.168.1.250';

export interface PersistedSecurityConfig {
  pinEnabled: boolean;
  pinSalt: string;
  pinHash: string;
  hostDisplayName: string;
  maxFileSizeMb: number;
  githubToken?: string;
  autoSharePrinters: boolean;
  fixedLocalIp?: string;
  fixedIpMode?: 'pinned' | 'auto';
  fixedPort?: number;
  strictBindFixedIp?: boolean;
}

export interface PrinterGatewayConfig {
  token: string;
  rawEnabled: boolean;
  rawPort?: number;
  rawUserDisabled?: boolean;
}

export interface PersistedState {
  files: SharedFile[];
  textSnippets: SharedTextItem[];
  hostShares: HostShare[];
  networkPrinters: PrinterTarget[];
  printJobs: PrintJob[];
  printerGateways: Record<string, PrinterGatewayConfig>;
  security: PersistedSecurityConfig;
}

export const DATA_ROOT = process.env.LOCALBRIDGE_DATA_DIR?.trim()
  ? path.resolve(process.env.LOCALBRIDGE_DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');
export const VAULT_DIR = path.resolve(DATA_ROOT, 'vault');
export const STAGING_DIR = path.resolve(DATA_ROOT, 'staging');
export const SPOOL_DIR = path.resolve(DATA_ROOT, 'spool');
export const UPDATES_DIR = path.resolve(DATA_ROOT, 'updates');
const STATE_FILE = path.resolve(DATA_ROOT, 'state.json');
const STATE_BACKUP_FILE = path.resolve(DATA_ROOT, 'state.json.bak');

function ensureStorageDirs(): void {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  fs.mkdirSync(VAULT_DIR, { recursive: true });
  fs.mkdirSync(STAGING_DIR, { recursive: true });
  fs.mkdirSync(SPOOL_DIR, { recursive: true });
  fs.mkdirSync(UPDATES_DIR, { recursive: true });
}

export function resolveVaultPath(storedName: string): string {
  const safeBase = path.basename(storedName);
  const resolved = path.resolve(VAULT_DIR, safeBase);
  if (!resolved.startsWith(VAULT_DIR + path.sep)) {
    throw new Error('Invalid file path outside storage vault.');
  }
  return resolved;
}

export function resolveStagingPath(stagingName: string): string {
  const safeBase = path.basename(stagingName);
  const resolved = path.resolve(STAGING_DIR, safeBase);
  if (!resolved.startsWith(STAGING_DIR + path.sep)) {
    throw new Error('Invalid file path outside staging directory.');
  }
  return resolved;
}

export function resolveSpoolPath(spoolName: string): string {
  const safeBase = path.basename(spoolName);
  const resolved = path.resolve(SPOOL_DIR, safeBase);
  if (!resolved.startsWith(SPOOL_DIR + path.sep)) {
    throw new Error('Invalid file path outside spool directory.');
  }
  return resolved;
}

export function resolveUpdateStagingPath(fileName: string): string {
  ensureStorageDirs();
  const safeBase = path.basename(fileName);
  const resolved = path.resolve(UPDATES_DIR, safeBase);
  if (!resolved.startsWith(UPDATES_DIR + path.sep)) {
    throw new Error('Invalid file path outside updates directory.');
  }
  return resolved;
}

export function cleanupStaleStaging(maxAgeMs = 24 * 60 * 60 * 1000): void {
  ensureStorageDirs();
  const now = Date.now();
  try {
    for (const entry of fs.readdirSync(DATA_ROOT)) {
      if (entry.startsWith('state.json.') && entry.endsWith('.tmp')) {
        try {
          const target = path.resolve(DATA_ROOT, entry);
          const stat = fs.statSync(target);
          if (now - stat.mtimeMs > 60_000) {
            fs.unlinkSync(target);
          }
        } catch {
          // ignore cleanup errors
        }
      }
    }
  } catch {
    // ignore
  }
  for (const entry of fs.readdirSync(STAGING_DIR)) {
    try {
      const target = resolveStagingPath(entry);
      const stat = fs.statSync(target);
      if (now - stat.mtimeMs > maxAgeMs) {
        fs.unlinkSync(target);
      }
    } catch {
      // ignore cleanup errors
    }
  }
  for (const entry of fs.readdirSync(SPOOL_DIR)) {
    try {
      const target = resolveSpoolPath(entry);
      const stat = fs.statSync(target);
      if (now - stat.mtimeMs > 60 * 60 * 1000) {
        fs.unlinkSync(target);
      }
    } catch {
      // ignore cleanup errors
    }
  }
}

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || 'untitled.bin');
  const cleaned = base.replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 200) : 'shared-file.bin';
}

export function classifyFile(filename: string, mimeType: string): {
  extension: string;
  category: FileCategory;
} {
  const ext = path.extname(filename).replace(/^\./, '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();

  if (
    mime.startsWith('image/') ||
    ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tiff', 'ico', 'heic'].includes(ext)
  ) {
    return { extension: ext || 'img', category: 'image' };
  }
  if (
    mime === 'application/pdf' ||
    mime.startsWith('text/') ||
    [
      'pdf',
      'doc',
      'docx',
      'xls',
      'xlsx',
      'ppt',
      'pptx',
      'odt',
      'ods',
      'csv',
      'txt',
      'md',
      'rtf',
      'json',
      'xml',
      'yaml',
      'yml',
      'log',
    ].includes(ext)
  ) {
    return { extension: ext || 'doc', category: 'document' };
  }
  if (
    [
      'zip',
      'tar',
      'gz',
      'tgz',
      '7z',
      'rar',
      'bz2',
      'xz',
      'iso',
    ].includes(ext)
  ) {
    return { extension: ext || 'zip', category: 'archive' };
  }
  if (
    mime.startsWith('audio/') ||
    mime.startsWith('video/') ||
    ['mp3', 'wav', 'flac', 'aac', 'ogg', 'mp4', 'mkv', 'mov', 'avi', 'webm'].includes(ext)
  ) {
    return { extension: ext || 'media', category: 'media' };
  }
  if (
    ['exe', 'msi', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'apk', 'sh', 'bat', 'ps1'].includes(ext)
  ) {
    return { extension: ext || 'bin', category: 'executable' };
  }
  return { extension: ext || 'bin', category: 'other' };
}

const MIME_MAP: Record<string, string> = {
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

export function guessMimeType(filename: string): string {
  const ext = path.extname(filename).replace(/^\./, '').toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

export async function computeSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function tryReadParsedState(filePath: string): Partial<PersistedState> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Partial<PersistedState>;
  } catch {
    return null;
  }
}

function hydrateParsedState(
  parsed: Partial<PersistedState>,
  defaultHostName: string
): PersistedState {
  const validFiles = (Array.isArray(parsed.files) ? parsed.files : []).filter((f) => {
    try {
      return fs.existsSync(resolveVaultPath(f.storedName));
    } catch {
      return false;
    }
  });

  const validHostShares = (Array.isArray(parsed.hostShares) ? parsed.hostShares : [])
    .filter(
      (s) =>
        s &&
        typeof s.id === 'string' &&
        typeof s.label === 'string' &&
        typeof s.rootPath === 'string'
    )
    .map((s) => ({
      ...s,
      sourceKind:
        s.sourceKind === 'remote-agent' ? ('remote-agent' as const) : ('host' as const),
      machineName:
        typeof s.machineName === 'string' && s.machineName.trim()
          ? s.machineName.trim()
          : undefined,
    }));

  const loadedLimit = parsed.security?.maxFileSizeMb;
  const normalizedLimit =
    typeof loadedLimit === 'number' && loadedLimit >= 10
      ? loadedLimit === 500
        ? 10240
        : Math.min(10240, loadedLimit)
      : 10240;

  const loadedGateways: Record<string, PrinterGatewayConfig> = {};
  if (parsed.printerGateways && typeof parsed.printerGateways === 'object') {
    for (const [k, v] of Object.entries(parsed.printerGateways)) {
      if (v && typeof v.token === 'string' && v.token.length >= 16) {
        loadedGateways[k] = {
          token: v.token,
          rawEnabled: Boolean(v.rawEnabled),
          rawPort:
            typeof v.rawPort === 'number' && v.rawPort >= 9101 && v.rawPort <= 65535
              ? Math.round(v.rawPort)
              : undefined,
          rawUserDisabled: Boolean(v.rawUserDisabled),
        };
      }
    }
  }

  const validTextSnippets = (Array.isArray(parsed.textSnippets) ? parsed.textSnippets : [])
    .filter(
      (t): t is SharedTextItem =>
        Boolean(t) &&
        typeof t.id === 'string' &&
        t.id.length > 0 &&
        typeof t.text === 'string' &&
        t.text.trim().length > 0
    )
    .slice(0, 200)
    .map((t) => ({
      id: t.id,
      text: t.text.slice(0, 65536),
      title:
        typeof t.title === 'string' && t.title.trim().length > 0
          ? t.title.trim().slice(0, 100)
          : undefined,
      createdByDevice:
        typeof t.createdByDevice === 'string' && t.createdByDevice.trim().length > 0
          ? t.createdByDevice.trim().slice(0, 48)
          : 'LAN Device',
      createdByIp: typeof t.createdByIp === 'string' ? t.createdByIp : '',
      createdAt:
        typeof t.createdAt === 'string' && t.createdAt
          ? t.createdAt
          : new Date().toISOString(),
    }));

  return {
    files: validFiles,
    textSnippets: validTextSnippets,
    hostShares: validHostShares,
    networkPrinters: Array.isArray(parsed.networkPrinters)
      ? parsed.networkPrinters
      : [],
    printJobs: Array.isArray(parsed.printJobs)
      ? parsed.printJobs.slice(0, 150)
      : [],
    printerGateways: loadedGateways,
    security: {
      pinEnabled: Boolean(parsed.security?.pinEnabled),
      pinSalt: typeof parsed.security?.pinSalt === 'string' ? parsed.security.pinSalt : '',
      pinHash: typeof parsed.security?.pinHash === 'string' ? parsed.security.pinHash : '',
      hostDisplayName:
        typeof parsed.security?.hostDisplayName === 'string' &&
        parsed.security.hostDisplayName.trim().length > 0
          ? parsed.security.hostDisplayName.trim()
          : defaultHostName,
      maxFileSizeMb: normalizedLimit,
      githubToken:
        typeof parsed.security?.githubToken === 'string' &&
        parsed.security.githubToken.trim().length > 0
          ? parsed.security.githubToken.trim()
          : undefined,
      autoSharePrinters:
        typeof parsed.security?.autoSharePrinters === 'boolean'
          ? parsed.security.autoSharePrinters
          : true,
      fixedLocalIp: (() => {
        const explicitIp =
          typeof parsed.security?.fixedLocalIp === 'string' &&
          parsed.security.fixedLocalIp.trim().length > 0
            ? parsed.security.fixedLocalIp.trim()
            : undefined;
        const mode = parsed.security?.fixedIpMode;
        if (explicitIp) return explicitIp;
        if (mode === 'auto') return undefined;
        return DEFAULT_FIXED_LOCAL_IP;
      })(),
      fixedIpMode:
        parsed.security?.fixedIpMode === 'auto'
          ? ('auto' as const)
          : ('pinned' as const),
      fixedPort:
        typeof parsed.security?.fixedPort === 'number' &&
        parsed.security.fixedPort >= 1024 &&
        parsed.security.fixedPort <= 65535
          ? Math.round(parsed.security.fixedPort)
          : undefined,
      strictBindFixedIp: Boolean(parsed.security?.strictBindFixedIp),
    },
  };
}

export function loadState(defaultHostName: string): PersistedState {
  cleanupStaleStaging();
  const defaults: PersistedState = {
    files: [],
    textSnippets: [],
    hostShares: [],
    networkPrinters: [],
    printJobs: [],
    printerGateways: {},
    security: {
      pinEnabled: false,
      pinSalt: '',
      pinHash: '',
      hostDisplayName: defaultHostName,
      maxFileSizeMb: 10240,
      autoSharePrinters: true,
      fixedLocalIp: DEFAULT_FIXED_LOCAL_IP,
      fixedIpMode: 'pinned',
      fixedPort: 3000,
      strictBindFixedIp: false,
    },
  };

  const primaryParsed = tryReadParsedState(STATE_FILE);
  if (primaryParsed) {
    try {
      const hydrated = hydrateParsedState(primaryParsed, defaultHostName);
      if (!fs.existsSync(STATE_BACKUP_FILE)) {
        try {
          fs.copyFileSync(STATE_FILE, STATE_BACKUP_FILE);
        } catch {
          // ignore initial backup copy failure
        }
      }
      return hydrated;
    } catch {
      // fall through to backup recovery
    }
  }

  const backupParsed = tryReadParsedState(STATE_BACKUP_FILE);
  if (backupParsed) {
    try {
      const recovered = hydrateParsedState(backupParsed, defaultHostName);
      console.warn('[Storage Recovery] Restored state.json from state.json.bak after unclean shutdown.');
      saveState(recovered);
      return recovered;
    } catch {
      // fall through to defaults
    }
  }

  saveState(defaults);
  return defaults;
}

export function saveState(state: PersistedState): void {
  ensureStorageDirs();
  const serialized = JSON.stringify(state, null, 2);

  // Preserve last known-good state.json into state.json.bak before replacing
  if (tryReadParsedState(STATE_FILE)) {
    const bakTmpPath = `${STATE_BACKUP_FILE}.${process.pid}.tmp`;
    try {
      fs.copyFileSync(STATE_FILE, bakTmpPath);
      fs.renameSync(bakTmpPath, STATE_BACKUP_FILE);
    } catch {
      try {
        if (fs.existsSync(bakTmpPath)) fs.unlinkSync(bakTmpPath);
      } catch {
        // ignore
      }
    }
  }

  const tmpPath = `${STATE_FILE}.${process.pid}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, serialized, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      // fsync may not be supported on all filesystems
    }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, STATE_FILE);
}
