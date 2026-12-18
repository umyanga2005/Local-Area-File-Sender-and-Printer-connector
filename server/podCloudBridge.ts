import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
// @ts-expect-error bwip-js does not ship TypeScript declaration files
import bwipjs from 'bwip-js';
import PDFDocument from 'pdfkit';
import type { PrinterTarget } from '../src/types.ts';

const MM_TO_PT = 2.83464567;

export interface PodCloudBridgeOptions {
  getLanUrl: () => string;
  getPrinters: () => PrinterTarget[];
  resolveSpoolPath: (spoolName: string) => string;
  dispatchBarcodePdf: (params: {
    printer: PrinterTarget;
    filePath: string;
    spoolName: string;
    fileName: string;
    fileSizeBytes: number;
    copies: number;
    orientation: 'portrait' | 'landscape';
    submittedBy: string;
  }) => void;
}

export interface PodCloudBridgeHandle {
  syncPrinters: () => void;
  getStatus: () => { connected: boolean; cloudUrl: string; lastError: string | null };
  stop: () => void;
}

async function generateCenteredBarcodePdf(params: {
  orderNumber: string;
  trackingCode: string;
  paperWidthMm: number;
  paperHeightMm: number;
  outputPath: string;
}): Promise<number> {
  const { orderNumber, trackingCode, paperWidthMm, paperHeightMm, outputPath } = params;
  const widthPt = Math.max(40, paperWidthMm) * MM_TO_PT;
  const heightPt = Math.max(25, paperHeightMm) * MM_TO_PT;
  const isLargeLabel = paperWidthMm >= 95 && paperHeightMm >= 65; // e.g., 4" x 3" (101.6 x 76.2mm)
  const isWide = paperWidthMm >= 70;

  const barcodePng = await bwipjs.toBuffer({
    bcid: 'code128',
    text: trackingCode,
    scale: isLargeLabel ? 4 : 3,
    height: isLargeLabel ? 16 : 12,
    includetext: true,
    textxalign: 'center',
    textsize: isLargeLabel ? 12 : 10,
    backgroundcolor: 'FFFFFF',
    paddingwidth: 6,
    paddingheight: 3,
  });

  const marginX = Math.max(10, Math.round(widthPt * 0.05));
  const marginY = Math.max(8, Math.round(heightPt * 0.06));
  const contentWidth = widthPt - marginX * 2;

  const orderFontSize = isLargeLabel ? 16 : isWide ? 11 : 9;
  const trackFontSize = isLargeLabel ? 13.5 : isWide ? 10 : 8;
  const lineGap = isLargeLabel ? 6 : 3;
  const dividerGap = isLargeLabel ? 9 : 5;
  const barcodeBoxH = isLargeLabel
    ? Math.min(heightPt * 0.48, 102)
    : Math.max(36, heightPt * 0.44);

  // Measure total vertical block height so we center the entire label vertically AND horizontally
  const totalBlockH =
    orderFontSize * 1.2 +
    lineGap +
    trackFontSize * 1.2 +
    dividerGap * 2 +
    barcodeBoxH;
  const startY = Math.max(marginY, (heightPt - totalBlockH) / 2);

  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({
      size: [widthPt, heightPt],
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      autoFirstPage: true,
    });

    const stream = fs.createWriteStream(outputPath);
    doc.pipe(stream);

    let y = startY;

    // 1. Centered Order ID
    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(orderFontSize)
      .text(`ORDER ID: ${orderNumber}`, marginX, y, {
        width: contentWidth,
        align: 'center',
        lineBreak: false,
      });
    y += orderFontSize * 1.2 + lineGap;

    // 2. Centered Tracking Number
    doc
      .font('Helvetica-Bold')
      .fontSize(trackFontSize)
      .text(`TRACKING: ${trackingCode}`, marginX, y, {
        width: contentWidth,
        align: 'center',
        lineBreak: false,
      });
    y += trackFontSize * 1.2 + dividerGap;

    // 3. Centered Divider
    const dividerInset = isLargeLabel ? marginX + 12 : marginX;
    doc
      .strokeColor('#000000')
      .lineWidth(isLargeLabel ? 1 : 0.75)
      .moveTo(dividerInset, y)
      .lineTo(widthPt - dividerInset, y)
      .stroke();
    y += dividerGap;

    // 4. Centered Code 128 Tracking Barcode
    const availBarcodeH = Math.max(28, heightPt - y - marginY);
    doc.image(barcodePng, marginX, y, {
      fit: [contentWidth, Math.min(barcodeBoxH, availBarcodeH)],
      align: 'center',
      valign: 'center',
    });

    doc.end();
    stream.on('finish', resolve);
    stream.on('error', reject);
  });

  const stat = await fs.promises.stat(outputPath);
  return stat.size;
}

export function startPodCloudBridge(options: PodCloudBridgeOptions): PodCloudBridgeHandle {
  const enabled = String(process.env.POD_CLOUD_BRIDGE_ENABLED ?? 'true').toLowerCase() !== 'false';
  const cloudUrl = (process.env.POD_CLOUD_URL || 'https://podapi.dragongrouplk.com')
    .trim()
    .replace(/\/+$/, '');
  const bridgeKey = (process.env.POD_PRINT_BRIDGE_KEY || 'dg-pod-localbridge-2026').trim();

  let socket: Socket | null = null;
  let connected = false;
  let lastError: string | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;

  const mapPrinters = () =>
    options.getPrinters().map((p) => ({
      id: p.id,
      name: p.name,
      displayName: p.hostMachineName ? `${p.name} (${p.hostMachineName})` : p.name,
      sourceType: p.sourceType,
      hostMachineName: p.hostMachineName,
      status: p.status || 'ready',
      isDefault: Boolean(p.isDefault),
      isShared: true,
      ippToken: p.gateway?.token,
    }));

  const syncPrinters = () => {
    if (!socket || !socket.connected) return;
    socket.emit('host:printers_updated', {
      lanUrl: options.getLanUrl(),
      printers: mapPrinters(),
    });
  };

  if (!enabled) {
    console.log('[POD Cloud Bridge] Disabled via POD_CLOUD_BRIDGE_ENABLED=false');
    return {
      syncPrinters: () => {},
      getStatus: () => ({ connected: false, cloudUrl, lastError: 'Disabled' }),
      stop: () => {},
    };
  }

  console.log(`[POD Cloud Bridge] Connecting to ${cloudUrl}/print-bridge ...`);
  socket = io(`${cloudUrl}/print-bridge`, {
    auth: { bridgeKey },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 3000,
    reconnectionDelayMax: 15000,
  });

  socket.on('connect', () => {
    connected = true;
    lastError = null;
    const printers = mapPrinters();
    const lanUrl = options.getLanUrl();
    console.log(
      `[POD Cloud Bridge] Connected to POD Cloud (${cloudUrl}) — syncing ${printers.length} printer(s) from ${lanUrl}`,
    );
    socket?.emit('host:register', {
      hostname: os.hostname(),
      lanUrl,
      printers,
    });
  });

  socket.on('disconnect', (reason) => {
    connected = false;
    console.warn(`[POD Cloud Bridge] Disconnected (${reason}). Will auto-reconnect...`);
  });

  socket.on('connect_error', (err) => {
    connected = false;
    lastError = err?.message || 'Connection error';
  });

  socket.on('bridge:error', (payload: { error?: string }) => {
    lastError = payload?.error || 'Bridge rejected';
    console.error('[POD Cloud Bridge] Error:', lastError);
  });

  socket.on(
    'pod:print_barcode_bill',
    async (payload: {
      jobId: string;
      printerId: string;
      orderNumber: string;
      trackingCode: string;
      paperWidthMm?: number;
      paperHeightMm?: number;
      copies?: number;
    }) => {
      const jobId = payload?.jobId;
      try {
        const trackingCode = String(payload?.trackingCode || '').trim();
        const orderNumber = String(payload?.orderNumber || '').trim();
        if (!trackingCode) {
          socket?.emit('host:print_result', {
            jobId,
            ok: false,
            error: 'Tracking code missing — barcode generation skipped',
          });
          return;
        }

        const allPrinters = options.getPrinters();
        const target =
          allPrinters.find((p) => p.id === payload.printerId) ||
          allPrinters.find((p) => p.name === payload.printerId);

        if (!target) {
          socket?.emit('host:print_result', {
            jobId,
            ok: false,
            error: `Printer "${payload.printerId}" is not online on LocalBridge LAN`,
          });
          return;
        }

        const paperWidthMm = Number(payload.paperWidthMm) || 101.6;
        const paperHeightMm = Number(payload.paperHeightMm) || 76.2;
        const copies = Math.min(5, Math.max(1, Math.round(Number(payload.copies) || 1)));

        const spoolName = `pod-barcode-${crypto.randomUUID()}.pdf`;
        const filePath = options.resolveSpoolPath(spoolName);
        const fileSizeBytes = await generateCenteredBarcodePdf({
          orderNumber: orderNumber || 'N/A',
          trackingCode,
          paperWidthMm,
          paperHeightMm,
          outputPath: filePath,
        });

        options.dispatchBarcodePdf({
          printer: target,
          filePath,
          spoolName,
          fileName: `POD_Barcode_${orderNumber || trackingCode}.pdf`,
          fileSizeBytes,
          copies,
          orientation: 'portrait',
          submittedBy: `POD Auto-Print (${orderNumber})`,
        });

        console.log(
          `[POD Cloud Bridge] Dispatched ${paperWidthMm}x${paperHeightMm}mm barcode bill for ${orderNumber} (${trackingCode}) -> "${target.name}"`,
        );

        socket?.emit('host:print_result', {
          jobId,
          ok: true,
          message: `Barcode bill sent to ${target.name}`,
        });
      } catch (err: any) {
        console.error('[POD Cloud Bridge] Print job failed:', err);
        socket?.emit('host:print_result', {
          jobId,
          ok: false,
          error: err?.message || 'LocalBridge failed to print barcode bill',
        });
      }
    },
  );

  heartbeatTimer = setInterval(() => {
    if (socket && socket.connected) {
      socket.emit('host:heartbeat');
      syncPrinters();
    }
  }, 15000);

  return {
    syncPrinters,
    getStatus: () => ({ connected, cloudUrl, lastError }),
    stop: () => {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      socket?.disconnect();
      connected = false;
    },
  };
}
