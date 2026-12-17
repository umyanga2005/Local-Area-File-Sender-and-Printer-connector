import net from 'node:net';
import os from 'node:os';
import QRCode from 'qrcode';
import type { FixedIpStatusInfo, NetworkInterfaceInfo } from '../src/types.ts';
import type { PersistedSecurityConfig } from './storage.ts';

function computePrefixLength(netmask: string | undefined): number {
  if (!netmask) return 24;
  const parts = netmask.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return 24;
  }
  let bits = 0;
  for (const octet of parts) {
    let val = octet;
    while (val > 0) {
      bits += val & 1;
      val >>= 1;
    }
  }
  return bits || 24;
}

export function inferGatewayFromIp(ipv4: string | undefined): string {
  if (!ipv4 || !net.isIPv4(ipv4)) return '192.168.1.1';
  const parts = ipv4.split('.');
  return `${parts[0]}.${parts[1]}.${parts[2]}.1`;
}

export interface RawLanCandidate {
  name: string;
  address: string;
  macAddress?: string;
  netmask?: string;
  cidr?: string;
}

export function getLanInterfaceCandidatesSync(preferredIp?: string): RawLanCandidate[] {
  const ifaces = os.networkInterfaces();
  const candidates: RawLanCandidate[] = [];

  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        candidates.push({
          name,
          address: addr.address,
          macAddress:
            addr.mac && addr.mac !== '00:00:00:00:00:00' ? addr.mac.toUpperCase() : undefined,
          netmask: addr.netmask || '255.255.255.0',
          cidr: addr.cidr || `${addr.address}/${computePrefixLength(addr.netmask)}`,
        });
      }
    }
  }

  const normalizedPreferred = preferredIp?.trim() || '';
  candidates.sort((a, b) => {
    if (normalizedPreferred) {
      if (a.address === normalizedPreferred && b.address !== normalizedPreferred) return -1;
      if (b.address === normalizedPreferred && a.address !== normalizedPreferred) return 1;
    }
    const score = (item: { name: string; address: string }): number => {
      const lowerName = item.name.toLowerCase();
      const virtualPenalty =
        /docker|veth|br-|virbr|vmnet|vboxnet|tailscale|tun|tap|wg|zt/.test(lowerName) ? 10 : 0;
      if (item.address.startsWith('192.168.')) return virtualPenalty + 0;
      if (item.address.startsWith('10.')) return virtualPenalty + 1;
      if (item.address.startsWith('172.')) return virtualPenalty + 2;
      return virtualPenalty + 3;
    };
    return score(a) - score(b);
  });

  return candidates;
}

export async function getLanInterfaces(
  port: number,
  preferredIp?: string
): Promise<NetworkInterfaceInfo[]> {
  const candidates = getLanInterfaceCandidatesSync(preferredIp);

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
        macAddress: item.macAddress,
        netmask: item.netmask,
        cidr: item.cidr,
      });
    } catch {
      results.push({
        name: item.name,
        address: item.address,
        url,
        qrSvg: '',
        macAddress: item.macAddress,
        netmask: item.netmask,
        cidr: item.cidr,
      });
    }
  }

  return results;
}

export async function getPinnedDisplayInterfaces(
  port: number,
  fixedLocalIp?: string
): Promise<NetworkInterfaceInfo[]> {
  const all = await getLanInterfaces(port, fixedLocalIp);
  const pinned = fixedLocalIp?.trim();
  if (!pinned || !net.isIPv4(pinned)) {
    return all;
  }

  const matched = all.find((iface) => iface.address === pinned);
  if (matched) {
    return [matched];
  }

  const url = `http://${pinned}:${port}`;
  let qrSvg = '';
  try {
    qrSvg = await QRCode.toString(url, {
      type: 'svg',
      margin: 1,
      width: 148,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    });
  } catch {
    qrSvg = '';
  }

  return [
    {
      name: 'Pinned Fixed IP (Not Currently Assigned)',
      address: pinned,
      url,
      qrSvg,
      netmask: '255.255.255.0',
      cidr: `${pinned}/24`,
    },
  ];
}

export function computeFixedIpStatus(
  security: PersistedSecurityConfig,
  activePort: number,
  activeBindHost: string,
  bindWarning?: string
): FixedIpStatusInfo {
  const allInterfaces = getLanInterfaceCandidatesSync(security.fixedLocalIp);
  const configuredIp = security.fixedLocalIp?.trim() || undefined;
  const configuredPort = security.fixedPort || activePort;
  const strictBind = Boolean(security.strictBindFixedIp);
  const primary = allInterfaces[0];
  const matched = configuredIp
    ? allInterfaces.find((i) => i.address === configuredIp)
    : primary;
  const ipMismatch = Boolean(configuredIp && !matched);

  const referenceIface = matched || primary;
  const gatewayIp = referenceIface?.address || configuredIp;

  return {
    configuredIp,
    configuredPort,
    activePort,
    strictBind,
    activeBindHost,
    matchedInterface: matched?.name,
    ipMismatch,
    currentPrimaryIp: primary?.address,
    macAddress: referenceIface?.macAddress,
    netmask: referenceIface?.netmask || '255.255.255.0',
    cidr: referenceIface?.cidr,
    gatewayHint: inferGatewayFromIp(gatewayIp),
    restartRequired: configuredPort !== activePort,
    bindWarning,
  };
}

export type StaticIpScriptTarget = 'windows' | 'macos' | 'linux';

export function buildStaticIpScript(
  osTarget: StaticIpScriptTarget,
  opts: {
    ipAddress: string;
    netmask: string;
    gateway: string;
    interfaceName?: string;
    port: number;
  }
): { filename: string; content: string } {
  const ip = net.isIPv4(opts.ipAddress) ? opts.ipAddress : '192.168.1.50';
  const netmask = net.isIPv4(opts.netmask) ? opts.netmask : '255.255.255.0';
  const prefixLen = computePrefixLength(netmask);
  const gateway = net.isIPv4(opts.gateway) ? opts.gateway : inferGatewayFromIp(ip);
  const ifaceName = (opts.interfaceName || 'Ethernet').replace(/["`\r\n]/g, '');

  if (osTarget === 'windows') {
    const content = [
      '@echo off',
      'REM DragonGroup LocalBridge LAN - Fixed Static IPv4 Setup (Run as Administrator)',
      `REM Target IP: ${ip}  Mask: ${netmask}  Gateway: ${gateway}  Port: ${opts.port}`,
      'echo Configuring static IPv4 for interface "%LB_IFACE%"...',
      `set "LB_IFACE=${ifaceName}"`,
      `netsh interface ipv4 set address name="%LB_IFACE%" static ${ip} ${netmask} ${gateway}`,
      `netsh interface ipv4 set dnsservers name="%LB_IFACE%" static ${gateway} primary`,
      'netsh interface ipv4 add dnsservers name="%LB_IFACE%" 1.1.1.1 index=2',
      `netsh advfirewall firewall add rule name="DragonGroup LocalBridge LAN (${opts.port})" dir=in action=allow protocol=TCP localport=${opts.port} >nul 2>&1`,
      'echo Done! Verify with ipconfig.',
      'pause',
      '',
    ].join('\r\n');
    return { filename: `localbridge-static-ip-${ip}.bat`, content };
  }

  if (osTarget === 'macos') {
    const content = [
      '#!/usr/bin/env bash',
      '# DragonGroup LocalBridge LAN - Fixed Static IPv4 Setup (macOS)',
      'set -euo pipefail',
      '',
      'SERVICE_NAME="${1:-Wi-Fi}"',
      'echo "Setting manual IPv4 on macOS network service: $SERVICE_NAME"',
      'echo "Available services:"',
      'networksetup -listallnetworkservices',
      'echo ""',
      `sudo networksetup -setmanual "$SERVICE_NAME" ${ip} ${netmask} ${gateway}`,
      `sudo networksetup -setdnsservers "$SERVICE_NAME" ${gateway} 1.1.1.1`,
      `echo "Static IP applied: http://${ip}:${opts.port}"`,
      '',
    ].join('\n');
    return { filename: `localbridge-static-ip-${ip}.command`, content };
  }

  const linuxIface = (opts.interfaceName || 'eth0').replace(/[^a-zA-Z0-9._-]/g, '') || 'eth0';
  const content = [
    '#!/usr/bin/env bash',
    '# DragonGroup LocalBridge LAN - Fixed Static IPv4 Setup (Linux NetworkManager)',
    'set -euo pipefail',
    '',
    `IFACE="\${1:-${linuxIface}}"`,
    `IP_CIDR="${ip}/${prefixLen}"`,
    `GATEWAY="${gateway}"`,
    'CON_NAME=$(nmcli -t -f NAME,DEVICE connection show --active | awk -F: -v dev="$IFACE" \'$2==dev{print $1; exit}\')',
    '',
    'if [ -z "$CON_NAME" ]; then',
    '  echo "Active NetworkManager connection not found for $IFACE. Active connections:"',
    '  nmcli connection show --active',
    '  exit 1',
    'fi',
    '',
    'echo "Pinning static IP $IP_CIDR on connection: $CON_NAME ($IFACE)"',
    'sudo nmcli connection modify "$CON_NAME" ipv4.method manual ipv4.addresses "$IP_CIDR" ipv4.gateway "$GATEWAY" ipv4.dns "$GATEWAY 1.1.1.1"',
    'sudo nmcli connection up "$CON_NAME"',
    'if command -v ufw >/dev/null 2>&1; then',
    `  sudo ufw allow ${opts.port}/tcp || true`,
    'fi',
    `echo "Static IP active: http://${ip}:${opts.port}"`,
    '',
  ].join('\n');
  return { filename: `localbridge-static-ip-${ip}.sh`, content };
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
