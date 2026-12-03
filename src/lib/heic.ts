/**
 * Lazy HEIC/HEIF decoder wrapper.
 * `heic-to` is dynamically imported ONLY when a .heic or .heif file is actually encountered,
 * keeping initial bundle size fast and minimal.
 */

export function isHeicFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    lower.endsWith('.heic') ||
    lower.endsWith('.heif') ||
    file.type === 'image/heic' ||
    file.type === 'image/heif'
  );
}

export async function decodeHeicToPngBlob(
  file: File,
  onStatus?: (message: string) => void
): Promise<Blob> {
  onStatus?.('LOADING HEIC DECODER...');
  const { heicTo } = await import('heic-to');
  onStatus?.(`DECODING ${file.name.toUpperCase()}...`);
  const pngBlob = await heicTo({
    blob: file,
    type: 'image/png'
  });
  return pngBlob;
}
