import crypto from 'node:crypto';
import type { PersistedSecurityConfig } from './storage.ts';

const SESSION_SECRET =
  process.env.LAN_SESSION_SECRET && process.env.LAN_SESSION_SECRET.length >= 16
    ? process.env.LAN_SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const revokedBeforeMs = new Map<string, number>();

interface DownloadTicket {
  fileId: string;
  expiresAt: number;
}

interface HostFileTicket {
  shareId: string;
  relativePath: string;
  expiresAt: number;
}

const downloadTickets = new Map<string, DownloadTicket>();
const hostFileTickets = new Map<string, HostFileTicket>();
const agentPairingTokens = new Map<string, number>();

export function getEnvPin(): string {
  const raw = (process.env.LOCALBRIDGE_PIN || '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (
    !raw ||
    raw === 'MY_LOCALBRIDGE_PIN' ||
    raw === 'undefined' ||
    raw === 'null'
  ) {
    return '';
  }
  return raw;
}

export function isPinRequired(config: PersistedSecurityConfig): boolean {
  if (getEnvPin().length > 0) {
    return true;
  }
  return Boolean(config.pinEnabled && config.pinHash && config.pinSalt);
}

export function hashPin(pin: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, 32).toString('hex');
  return { salt, hash };
}

export function verifyPin(pin: string, config: PersistedSecurityConfig): boolean {
  const envPin = getEnvPin();
  if (envPin.length > 0) {
    const a = Buffer.from(pin, 'utf8');
    const b = Buffer.from(envPin, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  if (!config.pinEnabled || !config.pinHash || !config.pinSalt) {
    return true;
  }
  const derived = crypto.scryptSync(pin, config.pinSalt, 32);
  const expected = Buffer.from(config.pinHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function issueSessionToken(scope = 'lan-client'): string {
  const payload = Buffer.from(
    JSON.stringify({
      id: crypto.randomUUID(),
      scope,
      iat: Date.now(),
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      iat?: number;
      exp?: number;
      scope?: string;
    };
    if (!decoded.exp || decoded.exp < Date.now()) return false;
    const minIat = revokedBeforeMs.get('all') || 0;
    if ((decoded.iat || 0) < minIat) return false;
    return true;
  } catch {
    return false;
  }
}

export function revokeAllSessions(): void {
  revokedBeforeMs.set('all', Date.now());
}

export function issueDownloadTicket(fileId: string): string {
  const now = Date.now();
  for (const [key, item] of downloadTickets.entries()) {
    if (item.expiresAt < now) {
      downloadTickets.delete(key);
    }
  }
  const ticket = crypto.randomUUID();
  downloadTickets.set(ticket, {
    fileId,
    expiresAt: now + 60_000,
  });
  return ticket;
}

export function consumeDownloadTicket(ticket: string, fileId: string): boolean {
  const record = downloadTickets.get(ticket);
  if (!record) return false;
  downloadTickets.delete(ticket);
  if (record.expiresAt < Date.now()) return false;
  return record.fileId === fileId;
}

export function issueHostFileTicket(shareId: string, relativePath: string): string {
  const now = Date.now();
  for (const [key, item] of hostFileTickets.entries()) {
    if (item.expiresAt < now) {
      hostFileTickets.delete(key);
    }
  }
  const ticket = crypto.randomUUID();
  hostFileTickets.set(ticket, {
    shareId,
    relativePath,
    expiresAt: now + 60_000,
  });
  return ticket;
}

export function consumeHostFileTicket(
  ticket: string,
  shareId: string,
  relativePath: string
): boolean {
  const record = hostFileTickets.get(ticket);
  if (!record) return false;
  hostFileTickets.delete(ticket);
  if (record.expiresAt < Date.now()) return false;
  return record.shareId === shareId && record.relativePath === relativePath;
}

export function issueHostMediaToken(
  shareId: string,
  relativePath: string,
  ttlMs = 15 * 60 * 1000
): string {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      s: shareId,
      p: relativePath,
      iat: now,
      exp: now + ttlMs,
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`hm:${payload}`)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyHostMediaToken(
  token: string,
  shareId: string,
  relativePath: string
): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`hm:${payload}`)
    .digest('base64url');
  if (!constantTimeEqualToken(sig, expectedSig)) {
    return false;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      s?: string;
      p?: string;
      iat?: number;
      exp?: number;
    };
    if (!decoded.exp || decoded.exp < Date.now()) return false;
    const minIat = revokedBeforeMs.get('all') || 0;
    if ((decoded.iat || 0) < minIat) return false;
    return decoded.s === shareId && decoded.p === relativePath;
  } catch {
    return false;
  }
}

export function issueVaultMediaToken(fileId: string, ttlMs = 15 * 60 * 1000): string {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      f: fileId,
      iat: now,
      exp: now + ttlMs,
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`vm:${payload}`)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyVaultMediaToken(token: string, fileId: string): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`vm:${payload}`)
    .digest('base64url');
  if (!constantTimeEqualToken(sig, expectedSig)) {
    return false;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      f?: string;
      iat?: number;
      exp?: number;
    };
    if (!decoded.exp || decoded.exp < Date.now()) return false;
    const minIat = revokedBeforeMs.get('all') || 0;
    if ((decoded.iat || 0) < minIat) return false;
    return decoded.f === fileId;
  } catch {
    return false;
  }
}

export function issueAgentPairingToken(): string {
  const now = Date.now();
  for (const [k, exp] of agentPairingTokens.entries()) {
    if (exp < now) agentPairingTokens.delete(k);
  }
  const token = crypto.randomBytes(12).toString('hex');
  agentPairingTokens.set(token, now + 24 * 60 * 60 * 1000);
  return token;
}

export function verifyAgentAuth(token: string | undefined, config: PersistedSecurityConfig): boolean {
  if (!isPinRequired(config)) return true;
  if (!token) return false;
  const exp = agentPairingTokens.get(token);
  if (exp && exp >= Date.now()) return true;
  return verifySessionToken(token);
}

interface SpoolTicket {
  spoolName: string;
  expiresAt: number;
}

const spoolTickets = new Map<string, SpoolTicket>();

export function issueSpoolTicket(spoolName: string): string {
  const now = Date.now();
  for (const [key, item] of spoolTickets.entries()) {
    if (item.expiresAt < now) {
      spoolTickets.delete(key);
    }
  }
  const ticket = crypto.randomUUID();
  spoolTickets.set(ticket, {
    spoolName,
    expiresAt: now + 120_000,
  });
  return ticket;
}

export function consumeSpoolTicket(ticket: string, spoolName: string): boolean {
  const record = spoolTickets.get(ticket);
  if (!record) return false;
  spoolTickets.delete(ticket);
  if (record.expiresAt < Date.now()) return false;
  return record.spoolName === spoolName;
}

export function constantTimeEqualToken(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

