import { PDFDocument, degrees } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  canvasToBlob,
  loadImageFromBlob,
  normalizeImageSourceBlob,
  type OutputImageFormat
} from './imageEngine.ts';
import { throwIfAborted, yieldToMain } from './format.ts';

if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

export class EncryptedPdfError extends Error {
  constructor(filename: string) {
    super(
      `"${filename}" is encrypted or password-protected. Provide the document password locally in RAM to unlock it, or use an unencrypted copy.`
    );
    this.name = 'EncryptedPdfError';
  }
}

export interface PdfRenderHandle {
  numPages: number;
  getPage: (pageNum1Based: number) => Promise<pdfjsLib.PDFPageProxy>;
  destroy: () => Promise<void>;
}

export interface OrganizePagePlanItem {
  sourceId: string;
  pageIndex: number; // 0-based
  rotationDelta: number; // 0 | 90 | 180 | 270
}

export interface RasterizeCompressOptions {
  dpi: number;
  quality: number;
  grayscale: boolean;
  password?: string;
}

export interface TargetSizeCompressOptions {
  targetBytes: number;
  grayscale: boolean;
  password?: string;
}

export interface TargetSizeCompressResult {
  bytes: Uint8Array;
  pageCount: number;
  usedMode: 'lossless' | 'rasterize';
  chosenDpi?: number;
  chosenQuality?: number;
  metTarget: boolean;
}

export interface PdfMetadataAudit {
  pageCount: number;
  fields: Array<{ key: string; value: string }>;
  hasAnyMetadata: boolean;
}

export type PdfPageSizePreset = 'fit' | 'a4' | 'letter';
export type PdfMarginPreset = 'none' | 'compact' | 'standard';

export interface ImagesToPdfOptions {
  pageSize: PdfPageSizePreset;
  margin: PdfMarginPreset;
}

export interface PdfToImagesOptions {
  format: OutputImageFormat;
  quality: number;
  scale: number;
  pageIndices?: number[];
  password?: string;
}

export interface RenderedPageImage {
  pageNumber: number;
  blob: Blob;
  width: number;
  height: number;
}

const MARGIN_POINTS: Record<PdfMarginPreset, number> = {
  none: 0,
  compact: 18,
  standard: 36
};

const PAGE_POINTS: Record<Exclude<PdfPageSizePreset, 'fit'>, [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792]
};

export async function readFileAsBytes(file: File): Promise<Uint8Array> {
  const buf = await file.arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Loads an unencrypted PDF via pdf-lib. Throws EncryptedPdfError if password-protected.
 */
export async function loadUnencryptedPdf(bytes: Uint8Array, filename: string): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { ignoreEncryption: false });
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (msg.includes('encrypt') || msg.includes('password')) {
      throw new EncryptedPdfError(filename);
    }
    throw err;
  }
}

export async function openPdfRenderer(
  bytes: Uint8Array,
  filename = 'document.pdf',
  password?: string
): Promise<PdfRenderHandle> {
  const copy = new Uint8Array(bytes);
  const loadingTask = pdfjsLib.getDocument({ data: copy, password: password || undefined });
  try {
    const doc = await loadingTask.promise;
    return {
      numPages: doc.numPages,
      getPage: (pageNum1Based: number) => doc.getPage(pageNum1Based),
      destroy: async () => {
        await loadingTask.destroy();
      }
    };
  } catch (err) {
    await loadingTask.destroy().catch(() => undefined);
    const name = err instanceof Error ? err.name : '';
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (name === 'PasswordException' || msg.includes('password') || msg.includes('encrypt')) {
      throw new EncryptedPdfError(filename);
    }
    throw err;
  }
}

export async function renderPdfPageToCanvas(
  handle: PdfRenderHandle,
  pageNum1Based: number,
  scale: number,
  grayscale = false
): Promise<{
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  widthPt: number;
  heightPt: number;
}> {
  const page = await handle.getPage(pageNum1Based);
  const baseViewport = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Could not acquire 2D canvas context for PDF rendering.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;

  if (grayscale) {
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
      const lum = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
      data[i] = lum;
      data[i + 1] = lum;
      data[i + 2] = lum;
    }
    ctx.putImageData(imageData, 0, 0);
  }

  return {
    canvas,
    width: canvas.width,
    height: canvas.height,
    widthPt: baseViewport.width,
    heightPt: baseViewport.height
  };
}

export async function renderPdfThumbnailBlobUrl(
  handle: PdfRenderHandle,
  pageNum1Based: number,
  maxWidth = 180
): Promise<string> {
  const page = await handle.getPage(pageNum1Based);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(1.1, maxWidth / Math.max(1, base.width));
  const { canvas } = await renderPdfPageToCanvas(handle, pageNum1Based, scale, false);
  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.78);
  return URL.createObjectURL(blob);
}

export async function renderPdfHighResPreviewUrl(
  bytes: Uint8Array,
  pageIndex0Based: number,
  rotationDelta = 0
): Promise<string> {
  const handle = await openPdfRenderer(bytes);
  try {
    const { canvas } = await renderPdfPageToCanvas(handle, pageIndex0Based + 1, 1.8, false);
    if (rotationDelta % 360 === 0) {
      const blob = await canvasToBlob(canvas, 'image/png');
      return URL.createObjectURL(blob);
    }
    const rot = ((rotationDelta % 360) + 360) % 360;
    const swapped = rot === 90 || rot === 270;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = swapped ? canvas.height : canvas.width;
    outCanvas.height = swapped ? canvas.width : canvas.height;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');
    ctx.translate(outCanvas.width / 2, outCanvas.height / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
    const blob = await canvasToBlob(outCanvas, 'image/png');
    return URL.createObjectURL(blob);
  } finally {
    await handle.destroy();
  }
}

export async function buildPdfFromPagePlan(
  sourcesById: Map<string, Uint8Array>,
  plan: OrganizePagePlanItem[],
  onProgress?: (current: number, total: number) => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  const loadedDocs = new Map<string, PDFDocument>();

  for (let i = 0; i < plan.length; i += 1) {
    throwIfAborted(signal);
    const item = plan[i];
    let srcDoc = loadedDocs.get(item.sourceId);
    if (!srcDoc) {
      const bytes = sourcesById.get(item.sourceId);
      if (!bytes) throw new Error(`Missing source PDF for page ${i + 1}.`);
      srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: false });
      loadedDocs.set(item.sourceId, srcDoc);
    }

    const [copied] = await out.copyPages(srcDoc, [item.pageIndex]);
    if (item.rotationDelta) {
      const currentAngle = copied.getRotation().angle || 0;
      copied.setRotation(degrees((currentAngle + item.rotationDelta) % 360));
    }
    out.addPage(copied);

    onProgress?.(i + 1, plan.length);
    if ((i + 1) % 6 === 0) await yieldToMain();
  }

  throwIfAborted(signal);
  return out.save({ useObjectStreams: true });
}

export async function splitPlanIntoSinglePagePdfs(
  sourcesById: Map<string, Uint8Array>,
  plan: OrganizePagePlanItem[],
  baseFilename: string,
  onProgress?: (current: number, total: number) => void,
  signal?: AbortSignal
): Promise<Array<{ name: string; bytes: Uint8Array }>> {
  const loadedDocs = new Map<string, PDFDocument>();
  const results: Array<{ name: string; bytes: Uint8Array }> = [];

  for (let i = 0; i < plan.length; i += 1) {
    throwIfAborted(signal);
    const item = plan[i];
    let srcDoc = loadedDocs.get(item.sourceId);
    if (!srcDoc) {
      const bytes = sourcesById.get(item.sourceId);
      if (!bytes) throw new Error(`Missing source PDF for page ${i + 1}.`);
      srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: false });
      loadedDocs.set(item.sourceId, srcDoc);
    }

    const single = await PDFDocument.create();
    const [copied] = await single.copyPages(srcDoc, [item.pageIndex]);
    if (item.rotationDelta) {
      const currentAngle = copied.getRotation().angle || 0;
      copied.setRotation(degrees((currentAngle + item.rotationDelta) % 360));
    }
    single.addPage(copied);
    const bytes = await single.save({ useObjectStreams: true });
    const pad = String(i + 1).padStart(3, '0');
    results.push({ name: `${baseFilename}-page-${pad}.pdf`, bytes });

    onProgress?.(i + 1, plan.length);
    if ((i + 1) % 4 === 0) await yieldToMain();
  }

  return results;
}

export async function inspectPdfMetadata(
  bytes: Uint8Array,
  filename = 'document.pdf'
): Promise<PdfMetadataAudit> {
  const doc = await loadUnencryptedPdf(bytes, filename);
  const candidates: Array<[string, string | undefined]> = [
    ['Title', doc.getTitle()],
    ['Author', doc.getAuthor()],
    ['Subject', doc.getSubject()],
    ['Keywords', doc.getKeywords()],
    ['Creator', doc.getCreator()],
    ['Producer', doc.getProducer()],
    ['Creation Date', doc.getCreationDate()?.toISOString()],
    ['Modification Date', doc.getModificationDate()?.toISOString()]
  ];
  const fields = candidates
    .filter(([, val]) => Boolean(val && val.trim()))
    .map(([key, value]) => ({ key, value: value!.trim() }));

  return {
    pageCount: doc.getPageCount(),
    fields,
    hasAnyMetadata: fields.length > 0
  };
}

export async function compressPdfLossless(
  bytes: Uint8Array,
  filename = 'document.pdf',
  onProgress?: (current: number, total: number) => void,
  signal?: AbortSignal
): Promise<{ bytes: Uint8Array; pageCount: number }> {
  const src = await loadUnencryptedPdf(bytes, filename);
  const pageCount = src.getPageCount();
  const cleanDoc = await PDFDocument.create();
  const indices = src.getPageIndices();

  for (let i = 0; i < indices.length; i += 1) {
    throwIfAborted(signal);
    const [copied] = await cleanDoc.copyPages(src, [indices[i]]);
    cleanDoc.addPage(copied);
    onProgress?.(i + 1, pageCount);
    if ((i + 1) % 8 === 0) await yieldToMain();
  }

  cleanDoc.setTitle('');
  cleanDoc.setAuthor('');
  cleanDoc.setSubject('');
  cleanDoc.setKeywords([]);
  cleanDoc.setCreator('');
  cleanDoc.setProducer('');
  const epoch = new Date(0);
  cleanDoc.setCreationDate(epoch);
  cleanDoc.setModificationDate(epoch);

  throwIfAborted(signal);
  const outBytes = await cleanDoc.save({ useObjectStreams: true, addDefaultPage: false });
  return { bytes: outBytes, pageCount };
}

export async function compressPdfRasterize(
  bytes: Uint8Array,
  options: RasterizeCompressOptions,
  filename = 'document.pdf',
  onProgress?: (current: number, total: number) => void,
  signal?: AbortSignal
): Promise<{ bytes: Uint8Array; pageCount: number }> {
  const handle = await openPdfRenderer(bytes, filename, options.password);
  const outDoc = await PDFDocument.create();
  const scale = Math.max(0.5, options.dpi / 72);

  try {
    const total = handle.numPages;
    for (let i = 1; i <= total; i += 1) {
      throwIfAborted(signal);
      const { canvas, widthPt, heightPt } = await renderPdfPageToCanvas(
        handle,
        i,
        scale,
        options.grayscale
      );
      const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', options.quality);
      const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
      const embedded = await outDoc.embedJpg(jpegBytes);

      const page = outDoc.addPage([widthPt, heightPt]);
      page.drawImage(embedded, { x: 0, y: 0, width: widthPt, height: heightPt });

      onProgress?.(i, total);
      await yieldToMain();
    }

    throwIfAborted(signal);
    const outBytes = await outDoc.save({ useObjectStreams: true });
    return { bytes: outBytes, pageCount: handle.numPages };
  } finally {
    await handle.destroy();
  }
}

/**
 * Automatically selects the highest-quality (DPI, JPEG quality) tier that fits under `targetBytes`.
 * Tries lossless structure repack first if the PDF is unencrypted.
 */
export async function compressPdfToTargetSize(
  bytes: Uint8Array,
  options: TargetSizeCompressOptions,
  filename = 'document.pdf',
  onProgress?: (current: number, total: number, status?: string) => void,
  signal?: AbortSignal
): Promise<TargetSizeCompressResult> {
  throwIfAborted(signal);

  // Step 1: Try lossless repack if unencrypted
  if (!options.password) {
    try {
      onProgress?.(0, 1, 'TESTING LOSSLESS STRUCTURE REPACK...');
      const lossless = await compressPdfLossless(bytes, filename, undefined, signal);
      if (lossless.bytes.byteLength <= options.targetBytes) {
        return {
          bytes: lossless.bytes,
          pageCount: lossless.pageCount,
          usedMode: 'lossless',
          metTarget: true
        };
      }
    } catch (err) {
      if (!(err instanceof EncryptedPdfError)) throw err;
    }
  }

  // Step 2: Sample up to 3 representative pages across ordered quality tiers (highest -> smallest)
  const tiers: Array<{ dpi: number; quality: number }> = [
    { dpi: 150, quality: 0.78 },
    { dpi: 150, quality: 0.62 },
    { dpi: 120, quality: 0.65 },
    { dpi: 110, quality: 0.56 },
    { dpi: 96, quality: 0.5 },
    { dpi: 85, quality: 0.44 },
    { dpi: 72, quality: 0.36 }
  ];

  const handle = await openPdfRenderer(bytes, filename, options.password);
  let chosen = tiers[tiers.length - 1];

  try {
    const total = handle.numPages;
    const samplePages = Array.from(
      new Set([1, Math.max(1, Math.ceil(total / 2)), total])
    );

    // Binary search over tiers [0 .. tiers.length - 1] to find highest quality fitting budget
    let low = 0;
    let high = tiers.length - 1;
    let bestIdx = tiers.length - 1;

    while (low <= high) {
      throwIfAborted(signal);
      const mid = Math.floor((low + high) / 2);
      const tier = tiers[mid];
      onProgress?.(0, total, `CALIBRATING TARGET FIT (${tier.dpi} DPI · Q${Math.round(tier.quality * 100)})...`);

      let sampleSum = 0;
      for (const pNum of samplePages) {
        throwIfAborted(signal);
        const { canvas } = await renderPdfPageToCanvas(
          handle,
          pNum,
          tier.dpi / 72,
          options.grayscale
        );
        const blob = await canvasToBlob(canvas, 'image/jpeg', tier.quality);
        sampleSum += blob.size;
      }

      const avgPageBytes = sampleSum / samplePages.length;
      const estimatedPdfBytes = avgPageBytes * total * 1.07 + 4096;

      if (estimatedPdfBytes <= options.targetBytes) {
        bestIdx = mid;
        high = mid - 1; // Try higher quality
      } else {
        low = mid + 1; // Need stronger compression
      }
      await yieldToMain();
    }

    chosen = tiers[bestIdx];
  } finally {
    await handle.destroy();
  }

  // Step 3: Full rasterize pass at chosen tier
  const result = await compressPdfRasterize(
    bytes,
    {
      dpi: chosen.dpi,
      quality: chosen.quality,
      grayscale: options.grayscale,
      password: options.password
    },
    filename,
    (current, total) =>
      onProgress?.(
        current,
        total,
        `TARGET-FIT (${chosen.dpi} DPI · Q${Math.round(chosen.quality * 100)}) · PAGE ${current} / ${total}`
      ),
    signal
  );

  return {
    bytes: result.bytes,
    pageCount: result.pageCount,
    usedMode: 'rasterize',
    chosenDpi: chosen.dpi,
    chosenQuality: chosen.quality,
    metTarget: result.bytes.byteLength <= options.targetBytes
  };
}

export async function compileImagesToPdf(
  files: File[],
  options: ImagesToPdfOptions,
  onProgress?: (current: number, total: number, status?: string) => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const marginPt = MARGIN_POINTS[options.margin];

  for (let i = 0; i < files.length; i += 1) {
    throwIfAborted(signal);
    const file = files[i];
    onProgress?.(i, files.length, `PROCESSING ${file.name.toUpperCase()}...`);

    const sourceBlob = await normalizeImageSourceBlob(file, (msg) =>
      onProgress?.(i, files.length, msg)
    );
    throwIfAborted(signal);

    let embedded;
    if (sourceBlob.type === 'image/jpeg') {
      const raw = new Uint8Array(await sourceBlob.arrayBuffer());
      embedded = await doc.embedJpg(raw);
    } else if (sourceBlob.type === 'image/png') {
      const raw = new Uint8Array(await sourceBlob.arrayBuffer());
      embedded = await doc.embedPng(raw);
    } else {
      const { img, width, height, url } = await loadImageFromBlob(sourceBlob);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Could not create canvas context.');
        ctx.drawImage(img, 0, 0);
        const pngBlob = await canvasToBlob(canvas, 'image/png');
        const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
        embedded = await doc.embedPng(pngBytes);
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    const imgW = embedded.width;
    const imgH = embedded.height;

    let pageW: number;
    let pageH: number;
    if (options.pageSize === 'fit') {
      pageW = imgW + marginPt * 2;
      pageH = imgH + marginPt * 2;
    } else {
      [pageW, pageH] = PAGE_POINTS[options.pageSize];
    }

    const availW = Math.max(12, pageW - marginPt * 2);
    const availH = Math.max(12, pageH - marginPt * 2);
    const fitScale = Math.min(availW / imgW, availH / imgH);
    const drawW = imgW * fitScale;
    const drawH = imgH * fitScale;
    const x = (pageW - drawW) / 2;
    const y = (pageH - drawH) / 2;

    const page = doc.addPage([pageW, pageH]);
    page.drawImage(embedded, { x, y, width: drawW, height: drawH });

    onProgress?.(i + 1, files.length);
    await yieldToMain();
  }

  throwIfAborted(signal);
  return doc.save({ useObjectStreams: true });
}

export async function renderPdfToImages(
  bytes: Uint8Array,
  options: PdfToImagesOptions,
  filename = 'document.pdf',
  onProgress?: (current: number, total: number) => void,
  signal?: AbortSignal
): Promise<RenderedPageImage[]> {
  const handle = await openPdfRenderer(bytes, filename, options.password);
  try {
    const indices =
      options.pageIndices && options.pageIndices.length > 0
        ? options.pageIndices
        : Array.from({ length: handle.numPages }, (_, idx) => idx);

    const results: RenderedPageImage[] = [];
    for (let i = 0; i < indices.length; i += 1) {
      throwIfAborted(signal);
      const pageNumber = indices[i] + 1;
      const { canvas, width, height } = await renderPdfPageToCanvas(
        handle,
        pageNumber,
        options.scale,
        false
      );
      const blob = await canvasToBlob(canvas, options.format, options.quality);
      results.push({ pageNumber, blob, width, height });
      onProgress?.(i + 1, indices.length);
      await yieldToMain();
    }
    return results;
  } finally {
    await handle.destroy();
  }
}
