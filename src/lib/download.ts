import JSZip from 'jszip';

export interface ZipEntry {
  name: string;
  data: Blob | Uint8Array;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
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
    const count = seenCounts.get(entry.name) ?? 0;
    seenCounts.set(entry.name, count + 1);
    let safeName = entry.name;
    if (count > 0) {
      const dot = entry.name.lastIndexOf('.');
      safeName =
        dot > 0
          ? `${entry.name.slice(0, dot)}-${count + 1}${entry.name.slice(dot)}`
          : `${entry.name}-${count + 1}`;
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
