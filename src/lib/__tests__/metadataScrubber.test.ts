import { describe, it, expect } from 'vitest';
import {
  injectSampleExifIntoJpeg,
  inspectImageMetadata,
  stripJpegMetadataBinary,
  stripPngMetadataBinary,
  stripWebpMetadataBinary
} from '../metadataScrubber.ts';

function buildMinimalJpegWithSosPayload(): Uint8Array {
  const soi = [0xff, 0xd8];
  const app0 = [
    0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00,
    0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00
  ];
  const sosAndEntropy = [
    0xff, 0xda, 0x00, 0x04, 0x00, 0x00,
    0xde, 0xad, 0xbe, 0xef, 0x12, 0x34
  ];
  const eoi = [0xff, 0xd9];
  return new Uint8Array([...soi, ...app0, ...sosAndEntropy, ...eoi]);
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  dv.setUint32(8 + data.length, 0, false);
  return chunk;
}

function buildSyntheticPngWithMetadata(): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = makePngChunk('IHDR', new Uint8Array(13));
  const textPayload = new TextEncoder().encode('Software\0SecretEditor 9.0');
  const textChunk = makePngChunk('tEXt', textPayload);
  const exifChunk = makePngChunk('eXIf', new Uint8Array([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08]));
  const idat = makePngChunk('IDAT', new Uint8Array([0x08, 0xd7, 0x63, 0x00, 0x01]));
  const iend = makePngChunk('IEND', new Uint8Array(0));

  const parts = [sig, ihdr, textChunk, exifChunk, idat, iend];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function makeRiffChunk(fourcc: string, data: Uint8Array): Uint8Array {
  const pad = data.length % 2;
  const out = new Uint8Array(8 + data.length + pad);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < 4; i += 1) out[i] = fourcc.charCodeAt(i);
  dv.setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

function buildSyntheticWebpWithExifAndXmp(): Uint8Array {
  // VP8X flags: ICC (0x20) | EXIF (0x08) | XMP (0x04) = 0x2C
  const vp8xPayload = new Uint8Array(10);
  vp8xPayload[0] = 0x2c;
  const vp8x = makeRiffChunk('VP8X', vp8xPayload);
  const iccp = makeRiffChunk('ICCP', new Uint8Array([1, 2, 3, 4]));
  const vp8 = makeRiffChunk('VP8 ', new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]));
  const exif = makeRiffChunk('EXIF', new TextEncoder().encode('FakeExifPayload'));
  const xmp = makeRiffChunk('XMP ', new TextEncoder().encode('<x:xmpmeta>Secret</x:xmpmeta>'));

  const chunks = [vp8x, iccp, vp8, exif, xmp];
  const payloadLen = 4 + chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(8 + payloadLen);
  const dv = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  dv.setUint32(4, payloadLen, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP

  let cursor = 12;
  for (const c of chunks) {
    out.set(c, cursor);
    cursor += c.length;
  }
  return out;
}

describe('metadataScrubber (pure-TS ArrayBuffer binary scrubbing)', () => {
  it('strips JPEG APP1 EXIF/GPS and COM losslessly while preserving APP2 ICC profile by default', () => {
    const cleanBase = buildMinimalJpegWithSosPayload();
    const withExifIccAndCom = injectSampleExifIntoJpeg(cleanBase, true);

    const beforeAudit = inspectImageMetadata(withExifIccAndCom.buffer);
    expect(beforeAudit.format).toBe('JPEG');
    expect(beforeAudit.hasGps).toBe(true);
    expect(beforeAudit.hasIccProfile).toBe(true);
    expect(beforeAudit.exifApp1Bytes).toBeGreaterThan(0);

    // Default: preserveIcc = true
    const keepIcc = stripJpegMetadataBinary(withExifIccAndCom.buffer, { preserveIcc: true });
    expect(keepIcc.verifiedClean).toBe(true);
    expect(keepIcc.preservedIcc).toBe(true);
    expect(keepIcc.removedSegments).toEqual(['APP1', 'COM']);
    const afterKeepIcc = inspectImageMetadata(keepIcc.bytes.buffer);
    expect(afterKeepIcc.hasAnyMetadata).toBe(false);
    expect(afterKeepIcc.hasIccProfile).toBe(true);

    // Strict: preserveIcc = false removes APP2 ICC too and matches cleanBase byte-for-byte
    const dropIcc = stripJpegMetadataBinary(withExifIccAndCom.buffer, { preserveIcc: false });
    expect(dropIcc.verifiedClean).toBe(true);
    expect(dropIcc.preservedIcc).toBe(false);
    expect(dropIcc.removedSegments).toEqual(['APP1', 'APP2', 'COM']);
    expect(Array.from(dropIcc.bytes)).toEqual(Array.from(cleanBase));
  });

  it('detects and losslessly strips PNG tEXt and eXIf chunks while preserving IHDR/IDAT/IEND', () => {
    const png = buildSyntheticPngWithMetadata();
    const before = inspectImageMetadata(png.buffer);
    expect(before.format).toBe('PNG');
    expect(before.removedSegments).toEqual(['tEXt', 'eXIf']);

    const scrubbed = stripPngMetadataBinary(png.buffer);
    expect(scrubbed.verifiedClean).toBe(true);
    const asText = new TextDecoder('latin1').decode(scrubbed.bytes);
    expect(asText).toContain('IHDR');
    expect(asText).toContain('IDAT');
    expect(asText).toContain('IEND');
    expect(asText).not.toContain('tEXt');
    expect(asText).not.toContain('eXIf');
  });

  it('losslessly strips WebP EXIF & XMP RIFF chunks, clears VP8X flags, and updates RIFF size', () => {
    const webp = buildSyntheticWebpWithExifAndXmp();
    const before = inspectImageMetadata(webp.buffer);
    expect(before.format).toBe('WEBP');
    expect(before.hasAnyMetadata).toBe(true);
    expect(before.hasIccProfile).toBe(true);
    expect(before.removedSegments).toEqual(['EXIF', 'XMP']);

    const scrubbed = stripWebpMetadataBinary(webp.buffer);
    expect(scrubbed.verifiedClean).toBe(true);
    expect(scrubbed.preservedIcc).toBe(true);
    expect(scrubbed.removedSegments).toEqual(['EXIF', 'XMP']);
    expect(scrubbed.bytesStripped).toBeGreaterThan(0);

    // Verify RIFF size field matches output byteLength - 8
    const dv = new DataView(scrubbed.bytes.buffer);
    expect(dv.getUint32(4, true)).toBe(scrubbed.bytes.byteLength - 8);
    // Verify VP8X flags cleared EXIF (0x08) and XMP (0x04) while keeping ICC (0x20)
    expect(scrubbed.bytes[20]).toBe(0x20);
  });

  it('safely handles malformed/adversarial EXIF headers without hanging or crashing', () => {
    // Crafted JPEG APP1 EXIF with IFD entryCount = 65535 and truncated buffer
    const adversarial = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xe1, 0x00, 0x16,
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
      0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
      0xff, 0xff, // entryCount = 65535
      0x01, 0x0f,
      0xff, 0xd9
    ]);
    const audit = inspectImageMetadata(adversarial.buffer);
    expect(audit.format).toBe('JPEG');
    const scrubbed = stripJpegMetadataBinary(adversarial.buffer);
    expect(scrubbed.verifiedClean).toBe(true);
  });
});
