import dgram from 'node:dgram';
import type { PrinterTarget } from '../src/types.ts';
import { getDeterministicPrinterUuid } from './ippGateway.ts';

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;

const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_SRV = 33;
const TYPE_ANY = 255;

const CLASS_IN = 1;
const CLASS_IN_FLUSH = 0x8001;

interface DnsQuestion {
  name: string;
  qtype: number;
  qclass: number;
  unicastRequested: boolean;
}

interface DnsRecord {
  name: string;
  rtype: number;
  rclass: number;
  ttl: number;
  rdata: Buffer;
}

export interface MdnsSyncOptions {
  port: number;
  hostName: string;
  printers: PrinterTarget[];
  interfaces: Array<{ address: string }>;
  enabled?: boolean;
}

export interface MdnsStatus {
  active: boolean;
  hostname: string;
  advertisedCount: number;
  error?: string;
}

function sanitizeDnsHostLabel(raw: string): string {
  const cleaned = (raw || 'host')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return `${cleaned || 'localbridge'}-localbridge.local`;
}

function truncateUtf8Label(raw: string, maxBytes = 63): string {
  const cleaned = (raw || 'Printer')
    .replace(/[\x00-\x1f\x7f.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const str = cleaned || 'Printer';
  let out = '';
  let used = 0;
  for (const ch of str) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (used + chBytes > maxBytes) break;
    out += ch;
    used += chBytes;
  }
  return out.trim() || 'Printer';
}

function splitFqdnLabels(fqdn: string): string[] {
  const trimmed = fqdn.replace(/\.+$/, '');
  if (!trimmed) return [];
  // Service instance names can contain escaped dots or spaces; our sanitized names have no dots inside the instance label.
  return trimmed.split('.').filter(Boolean);
}

function encodeDnsName(fqdn: string): Buffer {
  const labels = splitFqdnLabels(fqdn);
  const parts: Buffer[] = [];
  for (const label of labels) {
    const buf = Buffer.from(label, 'utf8');
    const len = Math.min(63, buf.length);
    const hdr = Buffer.from([len]);
    parts.push(hdr, buf.subarray(0, len));
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function encodeTxtRdata(entries: string[]): Buffer {
  if (entries.length === 0) return Buffer.from([0]);
  const parts: Buffer[] = [];
  for (const item of entries) {
    const buf = Buffer.from(item, 'utf8').subarray(0, 255);
    parts.push(Buffer.from([buf.length]), buf);
  }
  return Buffer.concat(parts);
}

function encodeARdata(ipv4: string): Buffer | null {
  const octets = ipv4.split('.').map((n) => Number(n));
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return Buffer.from(octets);
}

function encodeSrvRdata(port: number, targetFqdn: string): Buffer {
  const hdr = Buffer.alloc(6);
  hdr.writeUInt16BE(0, 0); // priority
  hdr.writeUInt16BE(0, 2); // weight
  hdr.writeUInt16BE(Math.max(1, Math.min(65535, Math.round(port))), 4);
  return Buffer.concat([hdr, encodeDnsName(targetFqdn)]);
}

function readDnsName(buf: Buffer, startOffset: number): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let offset = startOffset;
  let jumped = false;
  let nextOffset = startOffset;
  const visited = new Set<number>();

  while (offset < buf.length) {
    if (visited.has(offset)) return null;
    visited.add(offset);

    const len = buf[offset];
    if (len === 0) {
      if (!jumped) nextOffset = offset + 1;
      return { name: labels.join('.').toLowerCase(), nextOffset };
    }

    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length) return null;
      const ptr = ((len & 0x3f) << 8) | buf[offset + 1];
      if (!jumped) nextOffset = offset + 2;
      offset = ptr;
      jumped = true;
      continue;
    }

    if (len > 63 || offset + 1 + len > buf.length) return null;
    labels.push(buf.subarray(offset + 1, offset + 1 + len).toString('utf8'));
    offset += 1 + len;
    if (!jumped) nextOffset = offset;
  }

  return null;
}

function parseDnsQuestions(msg: Buffer): { id: number; isQuery: boolean; questions: DnsQuestion[] } | null {
  if (msg.length < 12) return null;
  const id = msg.readUInt16BE(0);
  const flags = msg.readUInt16BE(2);
  const isQuery = (flags & 0x8000) === 0;
  const qdCount = msg.readUInt16BE(4);
  const questions: DnsQuestion[] = [];

  let offset = 12;
  for (let i = 0; i < qdCount; i++) {
    const parsed = readDnsName(msg, offset);
    if (!parsed || parsed.nextOffset + 4 > msg.length) break;
    const qtype = msg.readUInt16BE(parsed.nextOffset);
    const rawClass = msg.readUInt16BE(parsed.nextOffset + 2);
    offset = parsed.nextOffset + 4;
    questions.push({
      name: parsed.name,
      qtype,
      qclass: rawClass & 0x7fff,
      unicastRequested: (rawClass & 0x8000) !== 0,
    });
  }

  return { id, isQuery, questions };
}

function encodeDnsRecord(rec: DnsRecord): Buffer {
  const nameBuf = encodeDnsName(rec.name);
  const meta = Buffer.alloc(10);
  meta.writeUInt16BE(rec.rtype, 0);
  meta.writeUInt16BE(rec.rclass, 2);
  meta.writeUInt32BE(Math.max(0, Math.round(rec.ttl)), 4);
  meta.writeUInt16BE(rec.rdata.length, 8);
  return Buffer.concat([nameBuf, meta, rec.rdata]);
}

export function buildMdnsResponsePackets(
  records: DnsRecord[],
  queryId = 0,
  maxBytes = 1320
): Buffer[] {
  if (records.length === 0) return [];
  const packets: Buffer[] = [];
  let batch: Buffer[] = [];
  let batchSize = 12;

  const flush = () => {
    if (batch.length === 0) return;
    const header = Buffer.alloc(12);
    header.writeUInt16BE(queryId & 0xffff, 0);
    header.writeUInt16BE(0x8400, 2); // Standard query response, authoritative
    header.writeUInt16BE(0, 4); // QDCOUNT
    header.writeUInt16BE(batch.length, 6); // ANCOUNT
    header.writeUInt16BE(0, 8); // NSCOUNT
    header.writeUInt16BE(0, 10); // ARCOUNT
    packets.push(Buffer.concat([header, ...batch]));
    batch = [];
    batchSize = 12;
  };

  for (const rec of records) {
    const encoded = encodeDnsRecord(rec);
    if (batch.length > 0 && batchSize + encoded.length > maxBytes) {
      flush();
    }
    batch.push(encoded);
    batchSize += encoded.length;
  }
  flush();
  return packets;
}

export class MdnsServiceResponder {
  private socket: dgram.Socket | null = null;
  private active = false;
  private lastError: string | undefined;
  private hostFqdn = 'localbridge-localbridge.local';
  private advertisedCount = 0;
  private records: DnsRecord[] = [];
  private recordIndex = new Map<string, DnsRecord[]>();
  private instanceBundleMap = new Map<string, DnsRecord[]>();
  private serviceSetSignature = '';
  private joinedAddrs = new Set<string>();
  private announceTimer: ReturnType<typeof setInterval> | null = null;
  private enabled = true;

  public getStatus(): MdnsStatus {
    return {
      active: this.active && this.enabled,
      hostname: this.hostFqdn,
      advertisedCount: this.enabled ? this.advertisedCount : 0,
      error: this.lastError,
    };
  }

  public start(): void {
    if (this.socket) return;
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = sock;

      sock.on('error', (err) => {
        this.active = false;
        this.lastError = err.message;
      });

      sock.on('message', (msg, rinfo) => {
        if (!this.enabled || !this.active || this.records.length === 0) return;
        const parsed = parseDnsQuestions(msg);
        if (!parsed || !parsed.isQuery || parsed.questions.length === 0) return;
        this.handleQuestions(parsed.id, parsed.questions, rinfo);
      });

      sock.bind(MDNS_PORT, () => {
        try {
          sock.setMulticastTTL(255);
          sock.setMulticastLoopback(true);
        } catch {
          // ignore unsupported socket options
        }
        this.active = true;
        this.lastError = undefined;
        this.refreshMemberships();
        this.announce();
      });

      if (!this.announceTimer) {
        this.announceTimer = setInterval(() => {
          if (this.enabled && this.active) {
            this.announce();
          }
        }, 60_000);
      }
    } catch (err) {
      this.active = false;
      this.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  public stop(): void {
    if (this.announceTimer) {
      clearInterval(this.announceTimer);
      this.announceTimer = null;
    }
    if (this.active && this.socket && this.records.length > 0) {
      // Send RFC 6762 goodbye packet (TTL=0) before closing socket
      const goodbye = this.records.map((r) => ({ ...r, ttl: 0 }));
      this.sendRecords(goodbye, 0);
    }
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }
    this.joinedAddrs.clear();
    this.active = false;
  }

  public sync(opts: MdnsSyncOptions): void {
    this.enabled = opts.enabled !== false;
    this.hostFqdn = sanitizeDnsHostLabel(opts.hostName);

    const nextRecords: DnsRecord[] = [];
    const nextIndex = new Map<string, DnsRecord[]>();
    const nextBundleMap = new Map<string, DnsRecord[]>();
    const aRecords: DnsRecord[] = [];

    const addIndexed = (rec: DnsRecord) => {
      nextRecords.push(rec);
      const key = rec.name.toLowerCase();
      const bucket = nextIndex.get(key) || [];
      bucket.push(rec);
      nextIndex.set(key, bucket);
    };

    const uniqueIps = Array.from(
      new Set(
        opts.interfaces
          .map((i) => i.address.trim())
          .filter((ip) => encodeARdata(ip) !== null)
      )
    );

    for (const ip of uniqueIps) {
      const rdata = encodeARdata(ip);
      if (!rdata) continue;
      const rec: DnsRecord = {
        name: this.hostFqdn,
        rtype: TYPE_A,
        rclass: CLASS_IN_FLUSH,
        ttl: 120,
        rdata,
      };
      aRecords.push(rec);
      addIndexed(rec);
    }

    const serviceTypes = new Set<string>(['_http._tcp.local']);

    // Advertise the LocalBridge web portal
    const httpInstance = `${truncateUtf8Label(`LocalBridge (${opts.hostName})`, 58)}._http._tcp.local`;
    const httpPtr: DnsRecord = {
      name: '_http._tcp.local',
      rtype: TYPE_PTR,
      rclass: CLASS_IN,
      ttl: 4500,
      rdata: encodeDnsName(httpInstance),
    };
    const httpSrv: DnsRecord = {
      name: httpInstance,
      rtype: TYPE_SRV,
      rclass: CLASS_IN_FLUSH,
      ttl: 120,
      rdata: encodeSrvRdata(opts.port, this.hostFqdn),
    };
    const httpTxt: DnsRecord = {
      name: httpInstance,
      rtype: TYPE_TXT,
      rclass: CLASS_IN_FLUSH,
      ttl: 4500,
      rdata: encodeTxtRdata([
        'txtvers=1',
        'path=/',
        `product=DragonGroup LocalBridge LAN`,
      ]),
    };
    addIndexed(httpPtr);
    addIndexed(httpSrv);
    addIndexed(httpTxt);
    nextBundleMap.set(httpInstance.toLowerCase(), [httpSrv, httpTxt, ...aRecords]);

    let sharedPrinterCount = 0;

    if (this.enabled) {
      const usedInstanceNames = new Set<string>();
      for (const printer of opts.printers) {
        if (!printer.gateway?.ippPath) continue;
        sharedPrinterCount += 1;
        serviceTypes.add('_ipp._tcp.local');
        serviceTypes.add('_universal._sub._ipp._tcp.local');

        let baseLabel = truncateUtf8Label(`DragonGroup - ${printer.name}`, 56);
        let suffix = 2;
        while (usedInstanceNames.has(baseLabel.toLowerCase())) {
          baseLabel = truncateUtf8Label(`DragonGroup - ${printer.name} ${suffix++}`, 56);
        }
        usedInstanceNames.add(baseLabel.toLowerCase());

        const ippInstance = `${baseLabel}._ipp._tcp.local`;
        const rpValue = printer.gateway.ippPath.replace(/^\/+/, '');
        const printerUuid = getDeterministicPrinterUuid(printer.gateway.printerKey || printer.id);
        const primaryIp = uniqueIps[0] || '192.168.1.250';
        const supportsDuplex = Boolean(printer.capabilities?.duplex);
        const supportsColor = printer.capabilities?.color !== false;
        const urfCaps = supportsDuplex
          ? 'W8,SRGB24,CP1,RS300-600,DM1'
          : 'W8,SRGB24,CP1,RS300-600';

        const ippPtr: DnsRecord = {
          name: '_ipp._tcp.local',
          rtype: TYPE_PTR,
          rclass: CLASS_IN,
          ttl: 4500,
          rdata: encodeDnsName(ippInstance),
        };
        const universalPtr: DnsRecord = {
          name: '_universal._sub._ipp._tcp.local',
          rtype: TYPE_PTR,
          rclass: CLASS_IN,
          ttl: 4500,
          rdata: encodeDnsName(ippInstance),
        };
        const ippSrv: DnsRecord = {
          name: ippInstance,
          rtype: TYPE_SRV,
          rclass: CLASS_IN_FLUSH,
          ttl: 120,
          rdata: encodeSrvRdata(opts.port, this.hostFqdn),
        };
        const ippTxt: DnsRecord = {
          name: ippInstance,
          rtype: TYPE_TXT,
          rclass: CLASS_IN_FLUSH,
          ttl: 4500,
          rdata: encodeTxtRdata([
            'txtvers=1',
            'qtotal=1',
            `rp=${rpValue}`,
            `ty=${printer.name.slice(0, 64)}`,
            `adminurl=http://${primaryIp}:${opts.port}/`,
            'priority=10',
            'kind=document,photo',
            'product=(DragonGroup LocalBridge)',
            `note=${(printer.hostMachineName || opts.hostName).slice(0, 64)}`,
            `UUID=${printerUuid}`,
            'pdl=image/urf,application/pdf,image/pwg-raster,image/jpeg,image/png,application/postscript,application/octet-stream',
            `URF=${urfCaps}`,
            'PaperMax=legal-A4',
            'air=none',
            `Color=${supportsColor ? 'T' : 'F'}`,
            `Duplex=${supportsDuplex ? 'T' : 'F'}`,
            'Scan=F',
            'Fax=F',
            'Bind=F',
            'Punch=F',
            'Collate=T',
            'Copies=T',
            'Staple=F',
          ]),
        };

        addIndexed(ippPtr);
        addIndexed(universalPtr);
        addIndexed(ippSrv);
        addIndexed(ippTxt);
        nextBundleMap.set(ippInstance.toLowerCase(), [ippSrv, ippTxt, ...aRecords]);

        if (printer.gateway.rawEnabled && printer.gateway.rawPort) {
          serviceTypes.add('_pdl-datastream._tcp.local');
          const rawInstance = `${baseLabel}._pdl-datastream._tcp.local`;
          const rawPtr: DnsRecord = {
            name: '_pdl-datastream._tcp.local',
            rtype: TYPE_PTR,
            rclass: CLASS_IN,
            ttl: 4500,
            rdata: encodeDnsName(rawInstance),
          };
          const rawSrv: DnsRecord = {
            name: rawInstance,
            rtype: TYPE_SRV,
            rclass: CLASS_IN_FLUSH,
            ttl: 120,
            rdata: encodeSrvRdata(printer.gateway.rawPort, this.hostFqdn),
          };
          const rawTxt: DnsRecord = {
            name: rawInstance,
            rtype: TYPE_TXT,
            rclass: CLASS_IN_FLUSH,
            ttl: 4500,
            rdata: encodeTxtRdata([
              'txtvers=1',
              'qtotal=1',
              `ty=${printer.name.slice(0, 80)}`,
              'product=(DragonGroup LocalBridge Raw 9100)',
              'pdl=application/octet-stream,application/pdf,application/postscript',
            ]),
          };
          addIndexed(rawPtr);
          addIndexed(rawSrv);
          addIndexed(rawTxt);
          nextBundleMap.set(rawInstance.toLowerCase(), [rawSrv, rawTxt, ...aRecords]);
        }
      }
    }

    for (const svcType of serviceTypes) {
      addIndexed({
        name: '_services._dns-sd._udp.local',
        rtype: TYPE_PTR,
        rclass: CLASS_IN,
        ttl: 4500,
        rdata: encodeDnsName(svcType),
      });
    }

    const sig = `${this.enabled}|${this.hostFqdn}|${uniqueIps.join(',')}|${opts.printers
      .map((p) => `${p.id}:${p.gateway?.ippPath}:${p.gateway?.rawEnabled}:${p.gateway?.rawPort}`)
      .join('|')}`;

    const changed = sig !== this.serviceSetSignature;
    this.serviceSetSignature = sig;
    this.records = nextRecords;
    this.recordIndex = nextIndex;
    this.instanceBundleMap = nextBundleMap;
    this.advertisedCount = sharedPrinterCount;

    if (!this.socket && this.enabled) {
      this.start();
    } else if (this.active) {
      this.refreshMemberships(uniqueIps);
      if (changed) {
        this.announce();
      }
    }
  }

  public announce(): void {
    if (!this.enabled || !this.active || this.records.length === 0) return;
    this.sendRecords(this.records, 0);
  }

  private refreshMemberships(ips?: string[]): void {
    if (!this.socket) return;
    const targets = ips && ips.length > 0 ? ips : [];
    for (const ip of targets) {
      if (this.joinedAddrs.has(ip)) continue;
      try {
        this.socket.addMembership(MDNS_ADDR, ip);
        this.joinedAddrs.add(ip);
      } catch {
        // ignore interface membership errors
      }
    }
    if (!this.joinedAddrs.has('default')) {
      try {
        this.socket.addMembership(MDNS_ADDR);
        this.joinedAddrs.add('default');
      } catch {
        // ignore
      }
    }
  }

  private handleQuestions(
    queryId: number,
    questions: DnsQuestion[],
    rinfo: dgram.RemoteInfo
  ): void {
    const matched = new Map<string, DnsRecord>();
    let preferUnicast = false;

    const addUnique = (rec: DnsRecord) => {
      const key = `${rec.name.toLowerCase()}|${rec.rtype}|${rec.rdata.toString('hex')}`;
      if (!matched.has(key)) matched.set(key, rec);
    };

    for (const q of questions) {
      if (q.qclass !== CLASS_IN && q.qclass !== TYPE_ANY) continue;
      if (q.unicastRequested) preferUnicast = true;
      const bucket = this.recordIndex.get(q.name.toLowerCase());
      if (!bucket) continue;

      for (const rec of bucket) {
        if (q.qtype === TYPE_ANY || q.qtype === rec.rtype) {
          addUnique(rec);
          if (rec.rtype === TYPE_PTR) {
            const target = readDnsName(rec.rdata, 0)?.name;
            if (target) {
              const bundle = this.instanceBundleMap.get(target.toLowerCase());
              if (bundle) {
                for (const extra of bundle) addUnique(extra);
              }
            }
          }
        }
      }
    }

    if (matched.size === 0) return;
    const list = Array.from(matched.values());
    if (preferUnicast && rinfo.address) {
      this.sendRecords(list, queryId, rinfo.address, rinfo.port);
    } else {
      this.sendRecords(list, 0);
    }
  }

  private sendRecords(
    records: DnsRecord[],
    queryId: number,
    destAddr = MDNS_ADDR,
    destPort = MDNS_PORT
  ): void {
    if (!this.socket) return;
    const packets = buildMdnsResponsePackets(records, queryId);
    for (const pkt of packets) {
      try {
        this.socket.send(pkt, destPort, destAddr, () => {
          // ignore transient UDP send errors
        });
      } catch {
        // ignore closed socket errors
      }
    }
  }
}
