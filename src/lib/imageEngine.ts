import { decodeHeicToPngBlob, isHeicFile } from './heic.ts';

export type OutputImageFormat = 'image/jpeg' | 'image/png' | 'image/webp';

export interface LoadedImage {
  img: HTMLImageElement;
  width: number;
  height: number;
  url: string;
}

export interface ConvertImageOptions {
  format: OutputImageFormat;
  quality: number;
  maxWidth?: number;
  maxHeight?: number;
  backgroundColor?: string;
}

export interface ConvertImageResult {
  blob: Blob;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  format: OutputImageFormat;
}

export function formatToExtension(format: OutputImageFormat): string {
  if (format === 'image/jpeg') return 'jpg';
  if (format === 'image/webp') return 'webp';
  return 'png';
}

export async function loadImageFromBlob(blob: Blob): Promise<LoadedImage> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Browser could not decode image file.'));
      img.src = url;
    });
    return {
      img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      url
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: OutputImageFormat,
  quality = 0.85
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Failed to encode image as ${mimeType}.`));
        } else {
          resolve(blob);
        }
      },
      mimeType,
      mimeType === 'image/png' ? undefined : quality
    );
  });
}

export async function normalizeImageSourceBlob(
  file: File,
  onStatus?: (message: string) => void
): Promise<Blob> {
  if (isHeicFile(file)) {
    return decodeHeicToPngBlob(file, onStatus);
  }
  return file;
}

export function computeContainedDimensions(
  width: number,
  height: number,
  maxWidth?: number,
  maxHeight?: number
): { width: number; height: number } {
  let scale = 1;
  if (maxWidth && maxWidth > 0 && width > maxWidth) {
    scale = Math.min(scale, maxWidth / width);
  }
  if (maxHeight && maxHeight > 0 && height > maxHeight) {
    scale = Math.min(scale, maxHeight / height);
  }
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}

export async function convertImageFile(
  file: File,
  options: ConvertImageOptions,
  onStatus?: (message: string) => void
): Promise<ConvertImageResult> {
  const sourceBlob = await normalizeImageSourceBlob(file, onStatus);
  const { img, width, height, url } = await loadImageFromBlob(sourceBlob);
  try {
    const target = computeContainedDimensions(width, height, options.maxWidth, options.maxHeight);
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;

    const ctx = canvas.getContext('2d', { alpha: options.format !== 'image/jpeg' });
    if (!ctx) throw new Error('Could not initialize 2D canvas context.');

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (options.format === 'image/jpeg') {
      ctx.fillStyle = options.backgroundColor || '#FFFFFF';
      ctx.fillRect(0, 0, target.width, target.height);
    }

    ctx.drawImage(img, 0, 0, target.width, target.height);
    const blob = await canvasToBlob(canvas, options.format, options.quality);
    return {
      blob,
      width: target.width,
      height: target.height,
      originalWidth: width,
      originalHeight: height,
      format: options.format
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Re-encodes an image cleanly via offscreen canvas (stripping all EXIF/XMP/IPTC metadata
 * and automatically baking EXIF orientation into the pixel grid).
 */
export async function scrubImageViaCanvas(
  file: File,
  mimeType: OutputImageFormat,
  quality = 0.94
): Promise<Blob> {
  const { img, width, height, url } = await loadImageFromBlob(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: mimeType !== 'image/jpeg' });
    if (!ctx) throw new Error('Could not initialize 2D canvas context.');
    if (mimeType === 'image/jpeg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(img, 0, 0, width, height);
    return await canvasToBlob(canvas, mimeType, quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}
