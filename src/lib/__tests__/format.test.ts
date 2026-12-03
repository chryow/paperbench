import { describe, it, expect } from 'vitest';
import {
  formatBytes,
  formatCompressionDelta,
  isAbortError,
  parsePageRange,
  sanitizeFilename,
  throwIfAborted
} from '../format.ts';

describe('parsePageRange', () => {
  it('parses standard multi-segment ranges and deduplicates preserving order', () => {
    const res = parsePageRange('1-3, 5, 8-10', 12);
    expect(res).toEqual({ ok: true, indices: [0, 1, 2, 4, 7, 8, 9] });

    const dedup = parsePageRange('2, 1-3, 3, 2-4', 5);
    expect(dedup).toEqual({ ok: true, indices: [1, 0, 2, 3] });
  });

  it('rejects out-of-bounds page numbers and ranges', () => {
    expect(parsePageRange('1-3, 15', 10).ok).toBe(false);
    expect(parsePageRange('0, 1', 10).ok).toBe(false);
    expect(parsePageRange('8-12', 10).ok).toBe(false);
  });

  it('rejects reversed ranges and invalid syntax', () => {
    expect(parsePageRange('5-2', 10).ok).toBe(false);
    expect(parsePageRange('1-3, abc', 10).ok).toBe(false);
    expect(parsePageRange('1,,2', 10).ok).toBe(false);
    expect(parsePageRange('   ', 10).ok).toBe(false);
  });
});

describe('formatBytes & formatCompressionDelta', () => {
  it('formats byte values cleanly across B, KB, MB, and GB', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.00 KB');
    expect(formatBytes(15 * 1024)).toBe('15.0 KB');
    expect(formatBytes(250 * 1024)).toBe('250 KB');
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.50 MB');
  });

  it('computes compression byte deltas and percentage savings accurately', () => {
    const saved = formatCompressionDelta(1000, 350);
    expect(saved).toEqual({
      bytesDiff: 650,
      percentSaved: 65,
      isSmaller: true,
      formatted: '-65.0%'
    });

    const grew = formatCompressionDelta(1000, 1125);
    expect(grew.isSmaller).toBe(false);
    expect(grew.bytesDiff).toBe(-125);
    expect(grew.formatted).toBe('+12.5%');
  });
});

describe('security helpers: sanitizeFilename & AbortSignal', () => {
  it('neutralizes path traversal, ZIP Slip slashes, null bytes, and reserved characters', () => {
    const traversed = sanitizeFilename('../../etc/passwd\0.pdf');
    expect(traversed).not.toContain('..');
    expect(traversed).not.toContain('/');
    expect(traversed).not.toContain('\\');
    expect(traversed).not.toContain('\0');

    expect(sanitizeFilename('..\\..\\evil:file*name?.jpg')).toBe('-.-evilfilename.jpg');
    expect(sanitizeFilename('   ...   ', 'fallback.pdf')).toBe('fallback.pdf');
  });

  it('throws AbortError when AbortSignal is aborted', () => {
    const controller = new AbortController();
    expect(() => throwIfAborted(controller.signal)).not.toThrow();
    controller.abort();
    try {
      throwIfAborted(controller.signal);
      expect.unreachable('Expected throwIfAborted to throw');
    } catch (err) {
      expect(isAbortError(err)).toBe(true);
    }
  });
});
