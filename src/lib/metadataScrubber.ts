/**
 * Pure TypeScript binary metadata inspector & lossless ArrayBuffer scrubber
 * for JPEG (APP1-APP15 with optional ICC APP2 preservation, COM),
 * PNG (tEXt, zTXt, iTXt, eXIf, tIME), and WebP (RIFF EXIF/XMP chunks + VP8X flags).
 * Hardened against malformed/adversarial binaries with strict bounds & loop caps.
 */

export type ImageBinaryFormat = 'JPEG' | 'PNG' | 'WEBP' | 'UNKNOWN';

export interface MetadataAudit {
  format: ImageBinaryFormat;
  hasGps: boolean;
  gpsSummary: string | null;
  exifApp1Bytes: number;
  hasIccProfile: boolean;
  iccProfileBytes: number;
  totalMetadataBytes: number;
  hasCameraOrSoftwareHeaders: boolean;
  exifOrientation: number | null;
  detectedHeaders: Array<{ key: string; value: string }>;
  removedSegments: string[];
  hasAnyMetadata: boolean;
}

export interface BinaryScrubResult {
  bytes: Uint8Array;
  bytesStripped: number;
  removedSegments: string[];
  preservedIcc: boolean;
  verifiedClean: boolean;
}

export interface JpegScrubOptions {
  preserveIcc?: boolean;
}

const MAX_IFD_ENTRIES = 512;
const MAX_SEGMENTS = 4096;

const EXIF_TAG_NAMES: Record<number, string> = {
  0x010f: 'Camera Make',
  0x0110: 'Camera Model',
  0x0112: 'Orientation',
  0x0131: 'Software',
  0x0132: 'Date Modified',
  0x013b: 'Artist / Author',
  0x8298: 'Copyright',
  0x8769: '_ExifIFD',
  0x8825: '_GpsIFD',
  0x9003: 'Date Taken',
  0xa434: 'Lens Model'
};

const PNG_METADATA_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

function readAscii(view: DataView, offset: number, maxLen: number): string {
  if (offset < 0 || offset >= view.byteLength) return '';
  let out = '';
  const limit = Math.min(view.byteLength, offset + Math.min(maxLen, 512));
  for (let i = offset; i < limit; i += 1) {
    const c = view.getUint8(i);
    if (c === 0) break;
    if (c >= 32 && c <= 126) out += String.fromCharCode(c);
  }
  return out.trim();
}

function isIccProfileApp2(view: DataView, segOffset: number, segLength: number): boolean {
  // APP2 ICC header: FF E2 <2-byte len> "ICC_PROFILE\0" (12 bytes)
  if (segLength < 14 || segOffset + 16 > view.byteLength) return false;
  return readAscii(view, segOffset + 4, 12) === 'ICC_PROFILE';
}

function parseIfd(
  view: DataView,
  tiffStart: number,
  ifdOffset: number,
  littleEndian: boolean
): Record<string, string | number> {
  const result: Record<string, string | number> = {};
  if (ifdOffset < 0) return result;
  const base = tiffStart + ifdOffset;
  if (base < tiffStart || base + 2 > view.byteLength) return result;
  const entryCount = Math.min(view.getUint16(base, littleEndian), MAX_IFD_ENTRIES);

  for (let i = 0; i < entryCount; i += 1) {
    const pos = base + 2 + i * 12;
    if (pos + 12 > view.byteLength) break;
    const tag = view.getUint16(pos, littleEndian);
    const type = view.getUint16(pos + 2, littleEndian);
    const count = view.getUint32(pos + 4, littleEndian);
    const valField = pos + 8;
    const name = EXIF_TAG_NAMES[tag];
    if (!name) continue;

    if (type === 2 && count > 0) {
      const strPos = count > 4 ? tiffStart + view.getUint32(valField, littleEndian) : valField;
      if (strPos >= tiffStart && strPos < view.byteLength) {
        const text = readAscii(view, strPos, Math.min(count, 256));
        if (text) result[name] = text;
      }
    } else if (type === 3 && count >= 1) {
      result[name] = view.getUint16(valField, littleEndian);
    } else if (type === 4 && count >= 1) {
      result[name] = view.getUint32(valField, littleEndian);
    }
  }
  return result;
}

function parseGpsSummary(
  view: DataView,
  tiffStart: number,
  gpsOffset: number,
  littleEndian: boolean
): string | null {
  if (gpsOffset < 0) return null;
  const base = tiffStart + gpsOffset;
  if (base < tiffStart || base + 2 > view.byteLength) return null;
  const count = Math.min(view.getUint16(base, littleEndian), MAX_IFD_ENTRIES);
  if (count === 0) return null;

  let latRef = 'N';
  let lonRef = 'E';
  let lat: number | null = null;
  let lon: number | null = null;

  const readDms = (entryPos: number): number | null => {
    const valOff = tiffStart + view.getUint32(entryPos + 8, littleEndian);
    if (valOff < tiffStart || valOff + 24 > view.byteLength) return null;
    const d = view.getUint32(valOff, littleEndian) / (view.getUint32(valOff + 4, littleEndian) || 1);
    const m = view.getUint32(valOff + 8, littleEndian) / (view.getUint32(valOff + 12, littleEndian) || 1);
    const s = view.getUint32(valOff + 16, littleEndian) / (view.getUint32(valOff + 20, littleEndian) || 1);
    if (!Number.isFinite(d) || !Number.isFinite(m) || !Number.isFinite(s)) return null;
    return d + m / 60 + s / 3600;
  };

  for (let i = 0; i < count; i += 1) {
    const pos = base + 2 + i * 12;
    if (pos + 12 > view.byteLength) break;
    const tag = view.getUint16(pos, littleEndian);
    if (tag === 1) latRef = readAscii(view, pos + 8, 2) || 'N';
    if (tag === 2) lat = readDms(pos);
    if (tag === 3) lonRef = readAscii(view, pos + 8, 2) || 'E';
    if (tag === 4) lon = readDms(pos);
  }

  if (lat !== null && lon !== null) {
    const sLat = latRef === 'S' ? -lat : lat;
    const sLon = lonRef === 'W' ? -lon : lon;
    return `${sLat.toFixed(5)}°, ${sLon.toFixed(5)}°`;
  }
  return 'EMBEDDED';
}

export function detectBinaryFormat(buffer: ArrayBufferLike): ImageBinaryFormat {
  const view = new DataView(buffer);
  if (view.byteLength >= 4 && view.getUint16(0) === 0xffd8) return 'JPEG';
  if (
    view.byteLength >= 8 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a
  ) {
    return 'PNG';
  }
  if (
    view.byteLength >= 12 &&
    readAscii(view, 0, 4) === 'RIFF' &&
    readAscii(view, 8, 4) === 'WEBP'
  ) {
    return 'WEBP';
  }
  return 'UNKNOWN';
}

export function inspectImageMetadata(buffer: ArrayBufferLike): MetadataAudit {
  const format = detectBinaryFormat(buffer);
  const view = new DataView(buffer);
  const detectedHeaders: Array<{ key: string; value: string }> = [];
  const removedSegments: string[] = [];

  let hasGps = false;
  let gpsSummary: string | null = null;
  let exifApp1Bytes = 0;
  let hasIccProfile = false;
  let iccProfileBytes = 0;
  let totalMetadataBytes = 0;
  let hasCameraOrSoftwareHeaders = false;
  let exifOrientation: number | null = null;

  if (format === 'JPEG') {
    let offset = 2;
    let steps = 0;
    while (offset + 2 <= view.byteLength && steps < MAX_SEGMENTS) {
      steps += 1;
      if (view.getUint8(offset) !== 0xff) break;
      while (offset + 1 < view.byteLength && view.getUint8(offset + 1) === 0xff) {
        offset += 1;
      }
      if (offset + 1 >= view.byteLength) break;
      const marker = view.getUint8(offset + 1);
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        offset += 2;
        continue;
      }
      if (offset + 4 > view.byteLength) break;
      const segLength = view.getUint16(offset + 2);
      if (segLength < 2 || offset + 2 + segLength > view.byteLength) break;

      const totalSegBytes = 2 + segLength;

      if (marker === 0xe2 && isIccProfileApp2(view, offset, segLength)) {
        hasIccProfile = true;
        iccProfileBytes += totalSegBytes;
      } else if (marker >= 0xe1 && marker <= 0xef) {
        totalMetadataBytes += totalSegBytes;
        const appNum = marker - 0xe0;
        removedSegments.push(`APP${appNum}`);

        if (marker === 0xe1) {
          const id = readAscii(view, offset + 4, 6);
          if (id === 'Exif') {
            exifApp1Bytes += totalSegBytes;
            const tiffStart = offset + 10;
            if (tiffStart + 8 <= view.byteLength) {
              const endian = view.getUint16(tiffStart);
              const littleEndian = endian === 0x4949;
              if (endian === 0x4949 || endian === 0x4d4d) {
                const firstIfd = view.getUint32(tiffStart + 4, littleEndian);
                const ifd0 = parseIfd(view, tiffStart, firstIfd, littleEndian);

                if (typeof ifd0['Orientation'] === 'number') {
                  exifOrientation = ifd0['Orientation'];
                }

                for (const [k, v] of Object.entries(ifd0)) {
                  if (k.startsWith('_')) continue;
                  detectedHeaders.push({ key: k, value: String(v) });
                  if (['Camera Make', 'Camera Model', 'Software', 'Artist / Author'].includes(k)) {
                    hasCameraOrSoftwareHeaders = true;
                  }
                }

                if (typeof ifd0._ExifIFD === 'number') {
                  const sub = parseIfd(view, tiffStart, ifd0._ExifIFD, littleEndian);
                  for (const [k, v] of Object.entries(sub)) {
                    if (k.startsWith('_')) continue;
                    detectedHeaders.push({ key: k, value: String(v) });
                    if (k === 'Lens Model' || k === 'Date Taken') {
                      hasCameraOrSoftwareHeaders = true;
                    }
                  }
                }

                if (typeof ifd0._GpsIFD === 'number') {
                  const gps = parseGpsSummary(view, tiffStart, ifd0._GpsIFD, littleEndian);
                  if (gps) {
                    hasGps = true;
                    gpsSummary = gps;
                    detectedHeaders.push({ key: 'GPS Coordinates', value: gps });
                  }
                }
              }
            }
          } else {
            const xmp = readAscii(view, offset + 4, 32);
            if (xmp.includes('ns.adobe.com/xap')) {
              hasCameraOrSoftwareHeaders = true;
              detectedHeaders.push({ key: 'XMP Packet', value: `${totalSegBytes} bytes` });
            }
          }
        }
      } else if (marker === 0xfe) {
        totalMetadataBytes += totalSegBytes;
        removedSegments.push('COM');
        const comment = readAscii(view, offset + 4, segLength - 2);
        if (comment) {
          hasCameraOrSoftwareHeaders = true;
          detectedHeaders.push({ key: 'JPEG Comment', value: comment.slice(0, 120) });
        }
      }

      offset += totalSegBytes;
    }
  } else if (format === 'PNG') {
    let offset = 8;
    let steps = 0;
    while (offset + 12 <= view.byteLength && steps < MAX_SEGMENTS) {
      steps += 1;
      const length = view.getUint32(offset);
      const chunkType = readAscii(view, offset + 4, 4);
      const chunkTotal = 12 + length;
      if (chunkTotal < 12 || offset + chunkTotal > view.byteLength) break;

      if (chunkType === 'iCCP') {
        hasIccProfile = true;
        iccProfileBytes += chunkTotal;
      } else if (PNG_METADATA_CHUNKS.has(chunkType)) {
        totalMetadataBytes += chunkTotal;
        removedSegments.push(chunkType);
        if (chunkType === 'eXIf') {
          exifApp1Bytes += chunkTotal;
          hasCameraOrSoftwareHeaders = true;
          detectedHeaders.push({ key: 'PNG eXIf', value: `${length} bytes` });
        } else if (chunkType === 'tEXt') {
          hasCameraOrSoftwareHeaders = true;
          const raw = new Uint8Array(buffer, offset + 8, length);
          const nul = raw.indexOf(0);
          if (nul > 0) {
            const k = new TextDecoder('latin1').decode(raw.subarray(0, nul));
            const v = new TextDecoder('latin1').decode(raw.subarray(nul + 1));
            detectedHeaders.push({ key: `tEXt:${k}`, value: v.slice(0, 100) });
          } else {
            detectedHeaders.push({ key: 'PNG tEXt', value: `${length} bytes` });
          }
        } else {
          hasCameraOrSoftwareHeaders = true;
          detectedHeaders.push({ key: `PNG ${chunkType}`, value: `${length} bytes` });
        }
      }

      if (chunkType === 'IEND') break;
      offset += chunkTotal;
    }
  } else if (format === 'WEBP') {
    let offset = 12;
    let steps = 0;
    while (offset + 8 <= view.byteLength && steps < MAX_SEGMENTS) {
      steps += 1;
      const fourcc = readAscii(view, offset, 4);
      const size = view.getUint32(offset + 4, true);
      const chunkTotal = 8 + size + (size % 2);
      if (chunkTotal < 8 || offset + chunkTotal > view.byteLength) break;

      if (fourcc === 'ICCP') {
        hasIccProfile = true;
        iccProfileBytes += chunkTotal;
      } else if (fourcc === 'EXIF' || fourcc === 'XMP' || fourcc === 'XMP ') {
        totalMetadataBytes += chunkTotal;
        removedSegments.push(fourcc.trim());
        if (fourcc === 'EXIF') exifApp1Bytes += chunkTotal;
        hasCameraOrSoftwareHeaders = true;
        detectedHeaders.push({ key: `WebP ${fourcc.trim()}`, value: `${size} bytes` });
      }
      offset += chunkTotal;
    }
  }

  return {
    format,
    hasGps,
    gpsSummary,
    exifApp1Bytes,
    hasIccProfile,
    iccProfileBytes,
    totalMetadataBytes,
    hasCameraOrSoftwareHeaders,
    exifOrientation,
    detectedHeaders,
    removedSegments,
    hasAnyMetadata: totalMetadataBytes > 0 || detectedHeaders.length > 0
  };
}

/**
 * Losslessly strips APP1-APP15 (EXIF/XMP/IPTC) and COM segments from a JPEG ArrayBuffer.
 * Optionally preserves APP2 ICC_PROFILE color profiles (default true) so wide-gamut photos do not shift color.
 */
export function stripJpegMetadataBinary(
  buffer: ArrayBufferLike,
  options: JpegScrubOptions = {}
): BinaryScrubResult {
  const preserveIcc = options.preserveIcc ?? true;
  const src = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (src.byteLength < 4 || view.getUint16(0) !== 0xffd8) {
    throw new Error('Invalid JPEG file: missing SOI header.');
  }

  const keptParts: Uint8Array[] = [src.subarray(0, 2)];
  const removedSegments: string[] = [];
  let preservedIcc = false;
  let offset = 2;
  let steps = 0;

  while (offset + 2 <= src.byteLength && steps < MAX_SEGMENTS) {
    steps += 1;
    if (src[offset] !== 0xff) {
      keptParts.push(src.subarray(offset));
      break;
    }

    const markerStart = offset;
    while (offset + 1 < src.byteLength && src[offset + 1] === 0xff) {
      offset += 1;
    }
    if (offset + 1 >= src.byteLength) {
      keptParts.push(src.subarray(markerStart));
      break;
    }
    const marker = src[offset + 1];

    if (marker === 0xda) {
      keptParts.push(src.subarray(markerStart));
      break;
    }

    if (marker === 0xd9) {
      keptParts.push(src.subarray(markerStart, offset + 2));
      break;
    }

    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      keptParts.push(src.subarray(markerStart, offset + 2));
      offset += 2;
      continue;
    }

    if (offset + 4 > src.byteLength) {
      keptParts.push(src.subarray(markerStart));
      break;
    }

    const segLength = view.getUint16(offset + 2);
    const segEnd = offset + 2 + segLength;
    if (segLength < 2 || segEnd > src.byteLength) {
      keptParts.push(src.subarray(markerStart));
      break;
    }

    const isIcc = marker === 0xe2 && isIccProfileApp2(view, offset, segLength);
    const isAppMetadata = marker >= 0xe1 && marker <= 0xef;
    const isComment = marker === 0xfe;

    if (isIcc && preserveIcc) {
      preservedIcc = true;
      keptParts.push(src.subarray(markerStart, segEnd));
    } else if (isAppMetadata) {
      removedSegments.push(`APP${marker - 0xe0}`);
    } else if (isComment) {
      removedSegments.push('COM');
    } else {
      keptParts.push(src.subarray(markerStart, segEnd));
    }

    offset = segEnd;
  }

  const totalLen = keptParts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of keptParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }

  const verify = inspectImageMetadata(out.buffer);
  return {
    bytes: out,
    bytesStripped: Math.max(0, src.byteLength - out.byteLength),
    removedSegments,
    preservedIcc,
    verifiedClean: !verify.hasAnyMetadata
  };
}

/**
 * Losslessly strips non-critical PNG metadata chunks (tEXt, zTXt, iTXt, eXIf, tIME) directly in ArrayBuffer.
 */
export function stripPngMetadataBinary(buffer: ArrayBufferLike): BinaryScrubResult {
  const src = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (
    src.byteLength < 8 ||
    view.getUint32(0) !== 0x89504e47 ||
    view.getUint32(4) !== 0x0d0a1a0a
  ) {
    throw new Error('Invalid PNG file: missing PNG signature.');
  }

  const keptParts: Uint8Array[] = [src.subarray(0, 8)];
  const removedSegments: string[] = [];
  let preservedIcc = false;
  let offset = 8;
  let steps = 0;

  while (offset + 12 <= src.byteLength && steps < MAX_SEGMENTS) {
    steps += 1;
    const length = view.getUint32(offset);
    const chunkType = readAscii(view, offset + 4, 4);
    const chunkEnd = offset + 12 + length;
    if (chunkEnd <= offset || chunkEnd > src.byteLength) {
      keptParts.push(src.subarray(offset));
      break;
    }

    if (chunkType === 'iCCP') {
      preservedIcc = true;
      keptParts.push(src.subarray(offset, chunkEnd));
    } else if (PNG_METADATA_CHUNKS.has(chunkType)) {
      removedSegments.push(chunkType);
    } else {
      keptParts.push(src.subarray(offset, chunkEnd));
    }

    offset = chunkEnd;
    if (chunkType === 'IEND') break;
  }

  const totalLen = keptParts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of keptParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }

  const verify = inspectImageMetadata(out.buffer);
  return {
    bytes: out,
    bytesStripped: Math.max(0, src.byteLength - out.byteLength),
    removedSegments,
    preservedIcc,
    verifiedClean: !verify.hasAnyMetadata
  };
}

/**
 * Losslessly strips EXIF and XMP RIFF chunks from a WebP ArrayBuffer, clears VP8X EXIF/XMP flags,
 * and updates the RIFF container length header with zero pixel re-encoding.
 */
export function stripWebpMetadataBinary(buffer: ArrayBufferLike): BinaryScrubResult {
  const src = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (
    src.byteLength < 12 ||
    readAscii(view, 0, 4) !== 'RIFF' ||
    readAscii(view, 8, 4) !== 'WEBP'
  ) {
    throw new Error('Invalid WebP file: missing RIFF/WEBP header.');
  }

  const keptChunks: Uint8Array[] = [];
  const removedSegments: string[] = [];
  let preservedIcc = false;
  let offset = 12;
  let steps = 0;

  while (offset + 8 <= src.byteLength && steps < MAX_SEGMENTS) {
    steps += 1;
    const fourcc = readAscii(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const chunkTotal = 8 + size + (size % 2);
    if (chunkTotal < 8 || offset + chunkTotal > src.byteLength) {
      keptChunks.push(src.subarray(offset));
      break;
    }

    if (fourcc === 'EXIF' || fourcc === 'XMP' || fourcc === 'XMP ') {
      removedSegments.push(fourcc.trim());
    } else if (fourcc === 'VP8X' && size >= 10) {
      // Clone VP8X chunk and clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) flags
      const copy = new Uint8Array(src.subarray(offset, offset + chunkTotal));
      copy[8] = copy[8] & ~0x0c;
      keptChunks.push(copy);
    } else {
      if (fourcc === 'ICCP') preservedIcc = true;
      keptChunks.push(src.subarray(offset, offset + chunkTotal));
    }

    offset += chunkTotal;
  }

  const payloadLen = 4 + keptChunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(8 + payloadLen);
  const outView = new DataView(out.buffer);

  // RIFF header: "RIFF" + uint32 LE payload size + "WEBP"
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  outView.setUint32(4, payloadLen, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8);

  let cursor = 12;
  for (const chunk of keptChunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }

  const verify = inspectImageMetadata(out.buffer);
  return {
    bytes: out,
    bytesStripped: Math.max(0, src.byteLength - out.byteLength),
    removedSegments,
    preservedIcc,
    verifiedClean: !verify.hasAnyMetadata
  };
}

/**
 * Helper to inject valid APP1 EXIF (camera, software, author, GPS) + optional APP2 ICC + COM into JPEG.
 */
export function injectSampleExifIntoJpeg(
  jpegBytes: Uint8Array,
  includeIccProfile = false
): Uint8Array {
  if (jpegBytes.byteLength < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
    return jpegBytes;
  }

  const enc = (str: string): number[] => [...new TextEncoder().encode(str), 0];
  const makeBytes = enc('Leica Camera AG');
  const modelBytes = enc('Q3 Monochrome');
  const softwareBytes = enc('PaperBench Specimen Lab');
  const dateBytes = enc('2026:12:02 18:15:00');
  const artistBytes = enc('Field Archivist');

  const ifd0Offset = 8;
  const ifd0Entries = 6;
  const gpsIfdOffset = ifd0Offset + 2 + ifd0Entries * 12 + 4;
  const gpsEntries = 4;
  let heapCursor = gpsIfdOffset + 2 + gpsEntries * 12 + 4;

  const heapParts: number[][] = [];
  const alloc = (bytes: number[]): number => {
    const off = heapCursor;
    heapParts.push(bytes);
    heapCursor += bytes.length;
    return off;
  };

  const makeOff = alloc(makeBytes);
  const modelOff = alloc(modelBytes);
  const softwareOff = alloc(softwareBytes);
  const dateOff = alloc(dateBytes);
  const artistOff = alloc(artistBytes);

  const makeDms = (d: number, m: number, sTimes100: number): number[] => {
    const b = new Uint8Array(24);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, d, false);
    dv.setUint32(4, 1, false);
    dv.setUint32(8, m, false);
    dv.setUint32(12, 1, false);
    dv.setUint32(16, sTimes100, false);
    dv.setUint32(20, 100, false);
    return Array.from(b);
  };

  const latOff = alloc(makeDms(37, 46, 2960));
  const lonOff = alloc(makeDms(122, 25, 984));

  const tiff = new Uint8Array(heapCursor);
  const dv = new DataView(tiff.buffer);
  tiff[0] = 0x4d;
  tiff[1] = 0x4d;
  dv.setUint16(2, 0x002a, false);
  dv.setUint32(4, ifd0Offset, false);

  const writeEntry = (pos: number, tag: number, type: number, count: number, valOrOff: number) => {
    dv.setUint16(pos, tag, false);
    dv.setUint16(pos + 2, type, false);
    dv.setUint32(pos + 4, count, false);
    dv.setUint32(pos + 8, valOrOff, false);
  };

  dv.setUint16(ifd0Offset, ifd0Entries, false);
  let p = ifd0Offset + 2;
  writeEntry(p, 0x010f, 2, makeBytes.length, makeOff); p += 12;
  writeEntry(p, 0x0110, 2, modelBytes.length, modelOff); p += 12;
  writeEntry(p, 0x0131, 2, softwareBytes.length, softwareOff); p += 12;
  writeEntry(p, 0x0132, 2, dateBytes.length, dateOff); p += 12;
  writeEntry(p, 0x013b, 2, artistBytes.length, artistOff); p += 12;
  writeEntry(p, 0x8825, 4, 1, gpsIfdOffset); p += 12;
  dv.setUint32(p, 0, false);

  dv.setUint16(gpsIfdOffset, gpsEntries, false);
  p = gpsIfdOffset + 2;
  dv.setUint16(p, 1, false); dv.setUint16(p + 2, 2, false); dv.setUint32(p + 4, 2, false);
  tiff[p + 8] = 0x4e; tiff[p + 9] = 0x00; p += 12;
  writeEntry(p, 2, 5, 3, latOff); p += 12;
  dv.setUint16(p, 3, false); dv.setUint16(p + 2, 2, false); dv.setUint32(p + 4, 2, false);
  tiff[p + 8] = 0x57; tiff[p + 9] = 0x00; p += 12;
  writeEntry(p, 4, 5, 3, lonOff); p += 12;
  dv.setUint32(p, 0, false);

  let hPos = gpsIfdOffset + 2 + gpsEntries * 12 + 4;
  for (const part of heapParts) {
    tiff.set(part, hPos);
    hPos += part.length;
  }

  const app1PayloadLen = 2 + 6 + tiff.length;
  const app1 = new Uint8Array(2 + app1PayloadLen);
  const app1Dv = new DataView(app1.buffer);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1Dv.setUint16(2, app1PayloadLen, false);
  app1.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
  app1.set(tiff, 10);

  const extraSegments: Uint8Array[] = [app1];

  if (includeIccProfile) {
    const iccHeader = new TextEncoder().encode('ICC_PROFILE\0');
    const iccBody = new Uint8Array([0x01, 0x01, 0x00, 0x00, 0x00, 0x10]);
    const iccLen = 2 + iccHeader.length + iccBody.length;
    const app2 = new Uint8Array(2 + iccLen);
    const app2Dv = new DataView(app2.buffer);
    app2[0] = 0xff;
    app2[1] = 0xe2;
    app2Dv.setUint16(2, iccLen, false);
    app2.set(iccHeader, 4);
    app2.set(iccBody, 4 + iccHeader.length);
    extraSegments.push(app2);
  }

  const commentText = new TextEncoder().encode('Created on PaperBench Local Device');
  const comLen = 2 + commentText.length;
  const com = new Uint8Array(2 + comLen);
  const comDv = new DataView(com.buffer);
  com[0] = 0xff;
  com[1] = 0xfe;
  comDv.setUint16(2, comLen, false);
  com.set(commentText, 4);
  extraSegments.push(com);

  const insertedBytes = extraSegments.reduce((s, seg) => s + seg.byteLength, 0);
  const out = new Uint8Array(jpegBytes.byteLength + insertedBytes);
  out.set(jpegBytes.subarray(0, 2), 0);
  let cursor = 2;
  for (const seg of extraSegments) {
    out.set(seg, cursor);
    cursor += seg.byteLength;
  }
  out.set(jpegBytes.subarray(2), cursor);
  return out;
}
