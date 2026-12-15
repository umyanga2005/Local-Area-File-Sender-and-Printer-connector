import os from 'node:os';
import QRCode from 'qrcode';
import type { NetworkInterfaceInfo } from '../src/types.ts';

export async function getLanInterfaces(port: number): Promise<NetworkInterfaceInfo[]> {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ name: string; address: string }> = [];

  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        candidates.push({ name, address: addr.address });
      }
    }
  }

  candidates.sort((a, b) => {
    const score = (ip: string): number => {
      if (ip.startsWith('192.168.')) return 0;
      if (ip.startsWith('10.')) return 1;
      if (ip.startsWith('172.')) return 2;
      return 3;
    };
    return score(a.address) - score(b.address);
  });

  const results: NetworkInterfaceInfo[] = [];
  for (const item of candidates) {
    const url = `http://${item.address}:${port}`;
    try {
      const qrSvg = await QRCode.toString(url, {
        type: 'svg',
        margin: 1,
        width: 148,
        color: {
          dark: '#0F172A',
          light: '#FFFFFF',
        },
      });
      results.push({
        name: item.name,
        address: item.address,
        url,
        qrSvg,
      });
    } catch {
      results.push({
        name: item.name,
        address: item.address,
        url,
        qrSvg: '',
      });
    }
  }

  return results;
}

export function normalizeClientIp(rawIp: string | undefined): string {
  if (!rawIp) return 'unknown';
  if (rawIp.startsWith('::ffff:')) return rawIp.slice(7);
  if (rawIp === '::1') return '127.0.0.1';
  return rawIp;
}

export function isLocalHostAddress(
  rawRemoteIp: string | undefined,
  rawLocalIp?: string
): boolean {
  const remote = normalizeClientIp(rawRemoteIp);
  if (
    remote === '127.0.0.1' ||
    remote === '::1' ||
    remote.toLowerCase() === 'localhost'
  ) {
    return true;
  }

  if (rawLocalIp) {
    const local = normalizeClientIp(rawLocalIp);
    if (remote !== 'unknown' && remote === local) {
      return true;
    }
  }

  const ifaces = os.networkInterfaces();
  for (const addrs of Object.values(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (normalizeClientIp(addr.address) === remote) {
        return true;
      }
    }
  }

  return false;
}
