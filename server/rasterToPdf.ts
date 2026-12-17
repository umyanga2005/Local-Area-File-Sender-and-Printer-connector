import zlib from 'node:zlib';

export interface DecodedRasterPage {
  width: number;
  height: number;
  dpiX: number;
  dpiY: number;
  colorComponents: 1 | 3; // 1 = DeviceGray, 3 = DeviceRGB
  pixels: Buffer;
}

/**
 * Decodes PackBits scanline-compressed pixels shared by Apple UNIRAST (image/urf)
 * and PWG-Raster (image/pwg-raster).
 * Each scanline block starts with:
 *   byte repeatCountMinus1 (repeat = byte + 1 identical rows)
 * Followed by PackBits commands until rowWidth pixels are produced:
 *   0..127   : repeat the next 1 pixel (n + 1) times
 *   128      : fill rest of scanline with 0xFF (white) and finish row
 *   129..255 : copy next (257 - n) literal pixels
 */
function decodePackBitsPages(
  buf: Buffer,
  startOffset: number,
  width: number,
  height: number,
  srcBytesPerPixel: number,
  colorComponents: 1 | 3,
  isCmyk: boolean
): { pixels: Buffer; nextOffset: number } {
  const dstRowStride = width * colorComponents;
  const pixels = Buffer.alloc(height * dstRowStride, 0xff);
  let offset = startOffset;
  let y = 0;

  const convertAndWritePixel = (dstRowOffset: number, x: number, srcPos: number) => {
    const outIdx = dstRowOffset + x * colorComponents;
    if (colorComponents === 1) {
      pixels[outIdx] = srcPos + 0 < buf.length ? buf[srcPos] : 0xff;
      return;
    }

    if (isCmyk && srcBytesPerPixel >= 4 && srcPos + 3 < buf.length) {
      const c = buf[srcPos] / 255;
      const m = buf[srcPos + 1] / 255;
      const yv = buf[srcPos + 2] / 255;
      const k = buf[srcPos + 3] / 255;
      pixels[outIdx] = Math.round(255 * (1 - c) * (1 - k));
      pixels[outIdx + 1] = Math.round(255 * (1 - m) * (1 - k));
      pixels[outIdx + 2] = Math.round(255 * (1 - yv) * (1 - k));
      return;
    }

    if (srcBytesPerPixel >= 3 && srcPos + 2 < buf.length) {
      pixels[outIdx] = buf[srcPos];
      pixels[outIdx + 1] = buf[srcPos + 1];
      pixels[outIdx + 2] = buf[srcPos + 2];
      return;
    }

    const gray = srcPos < buf.length ? buf[srcPos] : 0xff;
    pixels[outIdx] = gray;
    pixels[outIdx + 1] = gray;
    pixels[outIdx + 2] = gray;
  };

  while (y < height && offset < buf.length) {
    const lineRepeat = buf[offset] + 1;
    offset += 1;

    const firstRowOffset = y * dstRowStride;
    let x = 0;

    while (x < width && offset < buf.length) {
      const cmd = buf[offset];
      offset += 1;

      if (cmd === 128) {
        // Fill remaining pixels in this line with white (0xff)
        pixels.fill(0xff, firstRowOffset + x * colorComponents, firstRowOffset + dstRowStride);
        x = width;
        break;
      }

      if (cmd < 128) {
        const repeatCount = cmd + 1;
        const pixelPos = offset;
        offset += srcBytesPerPixel;
        const limit = Math.min(width, x + repeatCount);
        for (; x < limit; x++) {
          convertAndWritePixel(firstRowOffset, x, pixelPos);
        }
      } else {
        const literalCount = 257 - cmd;
        for (let i = 0; i < literalCount; i++) {
          const pixelPos = offset;
          offset += srcBytesPerPixel;
          if (x < width) {
            convertAndWritePixel(firstRowOffset, x, pixelPos);
            x += 1;
          }
        }
      }
    }

    const rowsToCopy = Math.min(lineRepeat, height - y);
    for (let r = 1; r < rowsToCopy; r++) {
      pixels.copy(pixels, (y + r) * dstRowStride, firstRowOffset, firstRowOffset + dstRowStride);
    }
    y += rowsToCopy;
  }

  return { pixels, nextOffset: offset };
}

export function decodeUrfPages(buf: Buffer): DecodedRasterPage[] {
  if (buf.length < 12 || buf.subarray(0, 8).toString('latin1') !== 'UNIRAST\0') {
    throw new Error('Not a valid UNIRAST (image/urf) payload.');
  }

  const pageCount = Math.max(1, Math.min(500, buf.readUInt32BE(8)));
  const pages: DecodedRasterPage[] = [];
  let offset = 12;

  for (let p = 0; p < pageCount && offset + 32 <= buf.length; p++) {
    const bitsPerPixel = buf[offset];
    const colorSpace = buf[offset + 1];
    const width = buf.readUInt32BE(offset + 12);
    const height = buf.readUInt32BE(offset + 16);
    const dpi = buf.readUInt32BE(offset + 20) || 300;
    offset += 32;

    if (width === 0 || height === 0 || width > 20000 || height > 25000) {
      break;
    }

    const srcBpp = Math.max(1, Math.round(bitsPerPixel / 8));
    const isCmyk = colorSpace === 6 && srcBpp >= 4;
    const colorComponents: 1 | 3 = srcBpp === 1 || colorSpace === 0 || colorSpace === 4 ? 1 : 3;

    const decoded = decodePackBitsPages(
      buf,
      offset,
      width,
      height,
      srcBpp,
      colorComponents,
      isCmyk
    );
    offset = decoded.nextOffset;

    pages.push({
      width,
      height,
      dpiX: dpi,
      dpiY: dpi,
      colorComponents,
      pixels: decoded.pixels,
    });
  }

  if (pages.length === 0) {
    throw new Error('Could not decode any pages from UNIRAST (image/urf) stream.');
  }
  return pages;
}

export function decodePwgRasterPages(buf: Buffer): DecodedRasterPage[] {
  if (buf.length < 4 + 1796 || buf.subarray(0, 4).toString('latin1') !== 'RaS2') {
    throw new Error('Not a valid PWG-Raster (RaS2) payload.');
  }

  const pages: DecodedRasterPage[] = [];
  let offset = 4;

  while (offset + 1796 <= buf.length && pages.length < 500) {
    const dpiX = buf.readUInt32BE(offset + 276) || 300;
    const dpiY = buf.readUInt32BE(offset + 280) || dpiX;
    const width = buf.readUInt32BE(offset + 372);
    const height = buf.readUInt32BE(offset + 376);
    const bitsPerPixel = buf.readUInt32BE(offset + 388) || 24;
    const numColors = buf.readUInt32BE(offset + 396) || 3;
    const colorSpace = buf.readUInt32BE(offset + 400);
    offset += 1796;

    if (width === 0 || height === 0 || width > 20000 || height > 25000) {
      break;
    }

    const srcBpp = Math.max(1, Math.round(bitsPerPixel / 8));
    const isCmyk = (colorSpace === 6 || numColors === 4) && srcBpp >= 4;
    const colorComponents: 1 | 3 =
      srcBpp === 1 || numColors === 1 || colorSpace === 3 || colorSpace === 18 ? 1 : 3;

    const decoded = decodePackBitsPages(
      buf,
      offset,
      width,
      height,
      srcBpp,
      colorComponents,
      isCmyk
    );
    offset = decoded.nextOffset;

    pages.push({
      width,
      height,
      dpiX,
      dpiY,
      colorComponents,
      pixels: decoded.pixels,
    });
  }

  if (pages.length === 0) {
    throw new Error('Could not decode any pages from PWG-Raster (RaS2) stream.');
  }
  return pages;
}

/**
 * Packages decoded RGB/Grayscale raster pages into a standard, universally printable PDF-1.4 document.
 */
export function buildPdfFromRasterPages(pages: DecodedRasterPage[]): Buffer {
  const objects: Buffer[] = [];
  const addObj = (body: string | Buffer[]): number => {
    const id = objects.length + 1;
    const parts = Array.isArray(body) ? body : [Buffer.from(body, 'latin1')];
    objects.push(
      Buffer.concat([
        Buffer.from(`${id} 0 obj\n`, 'latin1'),
        ...parts,
        Buffer.from('\nendobj\n', 'latin1'),
      ])
    );
    return id;
  };

  // Reserve obj 1 (Catalog) and obj 2 (Pages) placeholders
  objects.push(Buffer.alloc(0));
  objects.push(Buffer.alloc(0));

  const pageObjIds: number[] = [];

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pageW = Math.max(72, Math.round(((page.width / (page.dpiX || 300)) * 72) * 100) / 100);
    const pageH = Math.max(72, Math.round(((page.height / (page.dpiY || 300)) * 72) * 100) / 100);
    const compressedPixels = zlib.deflateSync(page.pixels, { level: 6 });
    const cs = page.colorComponents === 1 ? '/DeviceGray' : '/DeviceRGB';

    const imgId = addObj([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressedPixels.length} >>\nstream\n`,
        'latin1'
      ),
      compressedPixels,
      Buffer.from('\nendstream', 'latin1'),
    ]);

    const contentStream = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im${i} Do\nQ\n`;
    const contentId = addObj(
      `<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream`
    );

    const pageId = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageObjIds.push(pageId);
  }

  objects[0] = Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1');
  objects[1] = Buffer.from(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`,
    'latin1'
  );

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n', 'latin1')];
  const offsets: number[] = [0];
  let cursor = chunks[0].length;

  for (const obj of objects) {
    offsets.push(cursor);
    chunks.push(obj);
    cursor += obj.length;
  }

  const xrefOffset = cursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  xrefLines.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );
  chunks.push(Buffer.from(xrefLines.join(''), 'latin1'));
  return Buffer.concat(chunks);
}

export function convertRasterToPdfIfNeeded(
  rawBytes: Buffer,
  detectedExt: string
): { bytes: Buffer; ext: string; mimeType: string; convertedFrom?: string } | null {
  try {
    if (detectedExt === 'urf' || rawBytes.subarray(0, 8).toString('latin1') === 'UNIRAST\0') {
      const pages = decodeUrfPages(rawBytes);
      const pdfBytes = buildPdfFromRasterPages(pages);
      return {
        bytes: pdfBytes,
        ext: 'pdf',
        mimeType: 'application/pdf',
        convertedFrom: 'image/urf',
      };
    }
    if (detectedExt === 'pwg' || rawBytes.subarray(0, 4).toString('latin1') === 'RaS2') {
      const pages = decodePwgRasterPages(rawBytes);
      const pdfBytes = buildPdfFromRasterPages(pages);
      return {
        bytes: pdfBytes,
        ext: 'pdf',
        mimeType: 'application/pdf',
        convertedFrom: 'image/pwg-raster',
      };
    }
  } catch (err) {
    console.warn('Raster-to-PDF conversion skipped:', err instanceof Error ? err.message : err);
  }
  return null;
}
