import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
// @ts-expect-error bwip-js does not ship TypeScript declaration files
import bwipjs from 'bwip-js';
import QRCode from 'qrcode';
import PDFDocument from 'pdfkit';
import type { PrinterTarget } from '../src/types.ts';

const MM_TO_PT = 2.83464567;
const DOT_PT = 72 / 203; // 1 thermal printer dot at 203 DPI in PDF points

function snapToDotPt(pt: number): number {
  return Math.round(pt / DOT_PT) * DOT_PT;
}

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
    paperWidthMm?: number;
    paperHeightMm?: number;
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

  // 1. Encode Code 128 bar/space module widths via bwip-js raw API (no rasterization)
  const rawSymbols = bwipjs.raw({
    bcid: 'code128',
    text: trackingCode,
  }) as Array<{ sbs?: number[] }>;
  const sbs = rawSymbols?.[0]?.sbs;
  if (!Array.isArray(sbs) || sbs.length === 0) {
    throw new Error(`Failed to encode Code 128 barcode for "${trackingCode}"`);
  }
  const totalBarModules = sbs.reduce((sum, w) => sum + w, 0);
  const barQuietModules = 10; // >=10-module quiet zone on left and right

  // 2. Encode QR code matrix for mobile camera scanners (e.g. POS-by-Uma 250x250 qrbox)
  const qr = QRCode.create(trackingCode, { errorCorrectionLevel: 'M' });
  const qrSize = qr.modules.size;
  const qrQuietModules = 4;

  const marginX = Math.max(8, Math.round(widthPt * 0.045));
  const marginY = Math.max(6, Math.round(heightPt * 0.05));
  const contentWidth = widthPt - marginX * 2;
  const contentHeight = heightPt - marginY * 2;

  // Size QR code in integer 203-DPI dots
  const targetQrPt = isLargeLabel
    ? Math.min(58, contentHeight * 0.34, contentWidth * 0.28)
    : Math.min(Math.max(24, contentHeight * 0.34), contentWidth * 0.28);
  const qrDotsPerModule = Math.max(1, Math.min(7, Math.floor(targetQrPt / (qrSize * DOT_PT))));
  const qrModPt = qrDotsPerModule * DOT_PT;
  const qrDrawPt = qrSize * qrModPt;
  const qrQuietPt = qrQuietModules * qrModPt;

  const orderFontSize = isLargeLabel ? 15 : isWide ? 10.5 : 8.5;
  const trackFontSize = isLargeLabel ? 12.5 : isWide ? 9.5 : 7.5;
  const humanFontSize = isLargeLabel ? 10.5 : isWide ? 8.5 : 7;
  const headerGap = isLargeLabel ? 5 : 2.5;
  const dividerGap = isLargeLabel ? 7 : 4;
  const humanGap = isLargeLabel ? 4 : 2;
  const showBottomHumanText = heightPt >= 105;

  const textBlockH = orderFontSize * 1.2 + headerGap + trackFontSize * 1.2;
  const headerH = Math.max(textBlockH, qrDrawPt + 2);

  // Size Code 128 narrow module in integer 203-DPI dots (zero fractional scaling)
  const maxDotsForBar = Math.floor(contentWidth / DOT_PT);
  const barDotsPerModule = Math.max(
    1,
    Math.min(5, Math.floor(maxDotsForBar / (totalBarModules + barQuietModules * 2))),
  );
  const barModPt = barDotsPerModule * DOT_PT;
  const barsWidthPt = totalBarModules * barModPt;
  const barQuietPt = barQuietModules * barModPt;

  const fixedOverheadH =
    headerH +
    dividerGap * 2 +
    (showBottomHumanText ? humanGap + humanFontSize * 1.15 : 0);
  const maxBarcodeBarH = Math.max(22, contentHeight - fixedOverheadH);
  const barcodeBarH = snapToDotPt(
    Math.min(maxBarcodeBarH, isLargeLabel ? 76 : Math.max(26, heightPt * 0.36)),
  );

  const totalBlockH = fixedOverheadH + barcodeBarH;
  const startY = Math.max(marginY, (heightPt - totalBlockH) / 2);

  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({
      size: [widthPt, heightPt],
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      autoFirstPage: true,
    });

    const stream = fs.createWriteStream(outputPath);
    doc.pipe(stream);

    // Pure white page background
    doc.rect(0, 0, widthPt, heightPt).fill('#FFFFFF');

    // Header row: left = ORDER ID + TRACKING text, right = crisp vector QR code
    const qrX = snapToDotPt(widthPt - marginX - qrDrawPt);
    const qrY = snapToDotPt(startY + Math.max(0, (headerH - qrDrawPt) / 2));
    const leftTextWidth = Math.max(40, qrX - qrQuietPt - marginX - 6);
    const textStartY = startY + Math.max(0, (headerH - textBlockH) / 2);

    doc
      .fillColor('#000000')
      .font('Helvetica-Bold')
      .fontSize(orderFontSize)
      .text(`ORDER ID: ${orderNumber}`, marginX, textStartY, {
        width: leftTextWidth,
        align: 'left',
        lineBreak: false,
      });

    doc
      .font('Helvetica-Bold')
      .fontSize(trackFontSize)
      .text(`TRACKING: ${trackingCode}`, marginX, textStartY + orderFontSize * 1.2 + headerGap, {
        width: leftTextWidth,
        align: 'left',
        lineBreak: false,
      });

    // QR code white quiet zone + merged horizontal dark module runs
    doc
      .rect(
        qrX - qrQuietPt,
        qrY - qrQuietPt,
        qrDrawPt + qrQuietPt * 2,
        qrDrawPt + qrQuietPt * 2,
      )
      .fill('#FFFFFF');

    for (let r = 0; r < qrSize; r++) {
      let c = 0;
      while (c < qrSize) {
        if (!qr.modules.get(r, c)) {
          c++;
          continue;
        }
        const runStart = c;
        while (c < qrSize && qr.modules.get(r, c)) {
          c++;
        }
        doc
          .rect(
            qrX + runStart * qrModPt,
            qrY + r * qrModPt,
            (c - runStart) * qrModPt,
            qrModPt,
          )
          .fill('#000000');
      }
    }

    let y = startY + headerH + dividerGap;

    // Divider line
    doc
      .strokeColor('#000000')
      .lineWidth(isLargeLabel ? 1 : 0.75)
      .moveTo(marginX, y)
      .lineTo(widthPt - marginX, y)
      .stroke();
    y += dividerGap;

    // Centered Code 128 vector barcode with >=10-module white quiet zone
    const barStartX = snapToDotPt((widthPt - barsWidthPt) / 2);
    const barY = snapToDotPt(y);

    doc
      .rect(
        barStartX - barQuietPt,
        barY,
        barsWidthPt + barQuietPt * 2,
        barcodeBarH,
      )
      .fill('#FFFFFF');

    let cursorX = barStartX;
    for (let i = 0; i < sbs.length; i++) {
      const runPt = sbs[i] * barModPt;
      if (i % 2 === 0) {
        doc.rect(cursorX, barY, runPt, barcodeBarH).fill('#000000');
      }
      cursorX += runPt;
    }

    if (showBottomHumanText) {
      doc
        .fillColor('#000000')
        .font('Helvetica-Bold')
        .fontSize(humanFontSize)
        .text(trackingCode, marginX, barY + barcodeBarH + humanGap, {
          width: contentWidth,
          align: 'center',
          lineBreak: false,
        });
    }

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
          paperWidthMm,
          paperHeightMm,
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
