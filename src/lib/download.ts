import JSZip from 'jszip';
import { sanitizeFilename } from './format.ts';

export interface ZipEntry {
  name: string;
  data: Blob | Uint8Array;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const safeFilename = sanitizeFilename(filename, 'paperbench-file');
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeFilename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 4000);
}

export async function buildZipBlob(entries: ZipEntry[]): Promise<Blob> {
  const zip = new JSZip();
  const seenCounts = new Map<string, number>();

  for (const entry of entries) {
    const baseClean = sanitizeFilename(entry.name, 'file');
    const count = seenCounts.get(baseClean) ?? 0;
    seenCounts.set(baseClean, count + 1);
    let safeName = baseClean;
    if (count > 0) {
      const dot = baseClean.lastIndexOf('.');
      safeName =
        dot > 0
          ? `${baseClean.slice(0, dot)}-${count + 1}${baseClean.slice(dot)}`
          : `${baseClean}-${count + 1}`;
    }
    zip.file(safeName, entry.data);
  }

  return zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });
}

export async function downloadZipBundle(entries: ZipEntry[], zipFilename: string): Promise<Blob> {
  const blob = await buildZipBlob(entries);
  downloadBlob(blob, zipFilename);
  return blob;
}
