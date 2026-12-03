import { describe, it, expect } from 'vitest';
import {
  injectSampleExifIntoJpeg,
  inspectImageMetadata,
  stripJpegMetadataBinary,
  stripPngMetadataBinary
} from '../metadataScrubber.ts';

function buildMinimalJpegWithSosPayload(): Uint8Array {
  // SOI (FFD8) + APP0 JFIF (FFE0, len 16) + SOS (FFDA, len 4, dummy scan bytes) + EOI (FFD9)
  const soi = [0xff, 0xd8];
  const app0 = [
    0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00, // "JFIF\0"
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
  // Zeroed CRC placeholder is fine for structural chunk-stripping verification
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

describe('metadataScrubber (pure-TS ArrayBuffer binary scrubbing)', () => {
  it('detects and losslessly strips JPEG APP1 EXIF/GPS and COM while keeping SOI/APP0/SOS/EOI intact', () => {
    const cleanBase = buildMinimalJpegWithSosPayload();
    const withExifAndCom = injectSampleExifIntoJpeg(cleanBase);

    const beforeAudit = inspectImageMetadata(withExifAndCom.buffer);
    expect(beforeAudit.format).toBe('JPEG');
    expect(beforeAudit.hasGps).toBe(true);
    expect(beforeAudit.exifApp1Bytes).toBeGreaterThan(0);
    expect(beforeAudit.hasCameraOrSoftwareHeaders).toBe(true);
    expect(beforeAudit.removedSegments).toContain('APP1');
    expect(beforeAudit.removedSegments).toContain('COM');

    const scrubbed = stripJpegMetadataBinary(withExifAndCom.buffer);
    expect(scrubbed.verifiedClean).toBe(true);
    expect(scrubbed.bytesStripped).toBe(withExifAndCom.byteLength - cleanBase.byteLength);
    expect(scrubbed.removedSegments).toEqual(['APP1', 'COM']);

    // Verify exact byte-for-byte preservation of SOI + APP0 + SOS + entropy bitstream + EOI
    expect(Array.from(scrubbed.bytes)).toEqual(Array.from(cleanBase));
    expect(scrubbed.bytes[0]).toBe(0xff);
    expect(scrubbed.bytes[1]).toBe(0xd8);
    expect(scrubbed.bytes[scrubbed.bytes.length - 2]).toBe(0xff);
    expect(scrubbed.bytes[scrubbed.bytes.length - 1]).toBe(0xd9);
  });

  it('detects and losslessly strips PNG tEXt and eXIf chunks while preserving IHDR/IDAT/IEND', () => {
    const png = buildSyntheticPngWithMetadata();

    const before = inspectImageMetadata(png.buffer);
    expect(before.format).toBe('PNG');
    expect(before.hasAnyMetadata).toBe(true);
    expect(before.removedSegments).toEqual(['tEXt', 'eXIf']);

    const scrubbed = stripPngMetadataBinary(png.buffer);
    expect(scrubbed.verifiedClean).toBe(true);
    expect(scrubbed.bytesStripped).toBeGreaterThan(0);
    expect(scrubbed.removedSegments).toEqual(['tEXt', 'eXIf']);

    const after = inspectImageMetadata(scrubbed.bytes.buffer);
    expect(after.format).toBe('PNG');
    expect(after.hasAnyMetadata).toBe(false);
    // Signature + IHDR + IDAT + IEND remain intact
    const asText = new TextDecoder('latin1').decode(scrubbed.bytes);
    expect(asText).toContain('IHDR');
    expect(asText).toContain('IDAT');
    expect(asText).toContain('IEND');
    expect(asText).not.toContain('tEXt');
    expect(asText).not.toContain('eXIf');
  });
});
