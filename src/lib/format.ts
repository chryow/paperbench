export interface CompressionDelta {
  bytesDiff: number;
  percentSaved: number;
  isSmaller: boolean;
  formatted: string;
}

export type PageRangeResult =
  | { ok: true; indices: number[] }
  | { ok: false; error: string };

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'] as const;
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}

export function formatCompressionDelta(beforeBytes: number, afterBytes: number): CompressionDelta {
  if (!Number.isFinite(beforeBytes) || beforeBytes <= 0) {
    return { bytesDiff: 0, percentSaved: 0, isSmaller: false, formatted: '0.0%' };
  }
  const bytesDiff = beforeBytes - afterBytes;
  const rawPct = (bytesDiff / beforeBytes) * 100;
  const roundedPct = Math.round(rawPct * 10) / 10;
  if (bytesDiff > 0) {
    return {
      bytesDiff,
      percentSaved: roundedPct,
      isSmaller: true,
      formatted: `-${roundedPct.toFixed(1)}%`
    };
  }
  if (bytesDiff < 0) {
    return {
      bytesDiff,
      percentSaved: roundedPct,
      isSmaller: false,
      formatted: `+${Math.abs(roundedPct).toFixed(1)}%`
    };
  }
  return { bytesDiff: 0, percentSaved: 0, isSmaller: false, formatted: '0.0%' };
}

/**
 * Strictly parses 1-based page ranges such as "1-3, 5, 8-10" into deduplicated 0-based indices.
 * Rejects malformed tokens, reversed ranges (e.g. "5-2"), and out-of-bounds page numbers.
 */
export function parsePageRange(input: string, totalPages: number): PageRangeResult {
  if (!Number.isInteger(totalPages) || totalPages <= 0) {
    return { ok: false, error: 'Document has no pages.' };
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: `Enter a page range between 1 and ${totalPages} (e.g. 1-3, 5).` };
  }

  const tokens = trimmed.split(',').map((t) => t.trim());
  const indices: number[] = [];
  const seen = new Set<number>();

  for (const token of tokens) {
    if (!token) {
      return { ok: false, error: 'Empty segment near comma. Use format like 1-3, 5, 8-10.' };
    }

    if (/^\d+$/.test(token)) {
      const pageNum = Number.parseInt(token, 10);
      if (pageNum < 1 || pageNum > totalPages) {
        return {
          ok: false,
          error: `Page ${pageNum} is out of bounds (valid range: 1-${totalPages}).`
        };
      }
      const idx = pageNum - 1;
      if (!seen.has(idx)) {
        seen.add(idx);
        indices.push(idx);
      }
      continue;
    }

    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(token);
    if (rangeMatch) {
      const start = Number.parseInt(rangeMatch[1], 10);
      const end = Number.parseInt(rangeMatch[2], 10);
      if (start < 1 || end < 1 || start > totalPages || end > totalPages) {
        return {
          ok: false,
          error: `Range "${token}" exceeds document bounds (1-${totalPages}).`
        };
      }
      if (start > end) {
        return {
          ok: false,
          error: `Invalid reversed range "${token}". Start page must be <= end page.`
        };
      }
      for (let p = start; p <= end; p += 1) {
        const idx = p - 1;
        if (!seen.has(idx)) {
          seen.add(idx);
          indices.push(idx);
        }
      }
      continue;
    }

    return {
      ok: false,
      error: `Invalid syntax "${token}". Use page numbers and hyphens separated by commas (e.g. 1-3, 5).`
    };
  }

  if (indices.length === 0) {
    return { ok: false, error: 'No valid pages specified.' };
  }

  return { ok: true, indices };
}

export function stripExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? filename.slice(0, dot) : filename;
}

/**
 * Sanitizes user-supplied or file-derived filenames to prevent path traversal (../),
 * ZIP Slip entries, control characters, and OS-illegal filename characters.
 */
export function sanitizeFilename(raw: string, fallback = 'paperbench-output'): string {
  const withoutControl = Array.from(raw)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('');

  const cleaned = withoutControl
    .trim()
    .replace(/[/\\]+/g, '-')
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"|?*]/g, '')
    .replace(/^[\s.]+/, '')
    .replace(/[\s.]+$/, '')
    .slice(0, 180);

  return cleaned || fallback;
}

export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export function createAbortError(): Error {
  const err = new Error('Operation cancelled by user.');
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}
