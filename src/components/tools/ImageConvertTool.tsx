import { useCallback, useEffect, useRef, useState } from 'react';
import { DropZone } from '../DropZone.tsx';
import { ProgressLedger } from '../ProgressLedger.tsx';
import { ReceiptLedger } from '../ReceiptLedger.tsx';
import type { ProgressState, ReceiptItem, ToolProps } from '../../types.ts';
import {
  formatBytes,
  formatCompressionDelta,
  isAbortError,
  stripExtension,
  throwIfAborted,
  yieldToMain
} from '../../lib/format.ts';
import { isHeicFile } from '../../lib/heic.ts';
import {
  convertImageFile,
  formatToExtension,
  type OutputImageFormat
} from '../../lib/imageEngine.ts';
import { createSpecimenImage } from '../../lib/samples.ts';

interface LivePreview {
  origUrl: string;
  outUrl: string;
  origBytes: number;
  outBytes: number;
  width: number;
  height: number;
}

export function ImageConvertTool({ handoff, onConsumeHandoff, onSendToTool }: ToolProps) {
  const [files, setFiles] = useState<File[]>([]);
  const [format, setFormat] = useState<OutputImageFormat>('image/webp');
  const [quality, setQuality] = useState<number>(0.82);
  const [maxWidthInput, setMaxWidthInput] = useState<string>('');
  const [maxHeightInput, setMaxHeightInput] = useState<string>('');
  const [backgroundColor, setBackgroundColor] = useState<string>('#FFFFFF');

  const [showPreview, setShowPreview] = useState<boolean>(true);
  const [preview, setPreview] = useState<LivePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressState>({
    active: false,
    label: '',
    current: 0,
    total: 0
  });
  const [receipts, setReceipts] = useState<ReceiptItem[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const previewUrlsRef = useRef<{ orig?: string; out?: string }>({});

  const revokePreviewUrls = useCallback(() => {
    if (previewUrlsRef.current.orig) URL.revokeObjectURL(previewUrlsRef.current.orig);
    if (previewUrlsRef.current.out) URL.revokeObjectURL(previewUrlsRef.current.out);
    previewUrlsRef.current = {};
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      revokePreviewUrls();
    };
  }, [revokePreviewUrls]);

  const handleFiles = useCallback((incoming: File[]) => {
    const valid = incoming.filter((f) => f.type.startsWith('image/') || isHeicFile(f));
    if (valid.length === 0) {
      setNotice('UNSUPPORTED FILE: Drop PNG, JPG, WebP, or HEIC/HEIF images.');
      return;
    }
    setNotice(null);
    setFiles((prev) => [...prev, ...valid]);
  }, []);

  useEffect(() => {
    if (!handoff) return;
    const f = handoff.file;
    queueMicrotask(() => {
      onConsumeHandoff?.();
      handleFiles([f]);
    });
  }, [handoff, onConsumeHandoff, handleFiles]);

  // Live side-by-side visual quality preview for the first non-HEIC image in the queue
  useEffect(() => {
    const first = files[0];
    if (!showPreview || !first || isHeicFile(first)) {
      revokePreviewUrls();
      queueMicrotask(() => {
        setPreview(null);
        setPreviewLoading(false);
      });
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreviewLoading(true);
      try {
        const parsedW = maxWidthInput.trim() ? Number.parseInt(maxWidthInput, 10) : undefined;
        const parsedH = maxHeightInput.trim() ? Number.parseInt(maxHeightInput, 10) : undefined;
        const res = await convertImageFile(first, {
          format,
          quality,
          maxWidth: parsedW && parsedW > 0 ? parsedW : undefined,
          maxHeight: parsedH && parsedH > 0 ? parsedH : undefined,
          backgroundColor
        });
        if (cancelled) return;
        revokePreviewUrls();
        const origUrl = URL.createObjectURL(first);
        const outUrl = URL.createObjectURL(res.blob);
        previewUrlsRef.current = { orig: origUrl, out: outUrl };
        setPreview({
          origUrl,
          outUrl,
          origBytes: first.size,
          outBytes: res.blob.size,
          width: res.width,
          height: res.height
        });
      } catch {
        if (!cancelled) setPreview(null);
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 160);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [files, showPreview, format, quality, maxWidthInput, maxHeightInput, backgroundColor, revokePreviewUrls]);

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const runBatchConvert = async () => {
    if (files.length === 0 || progress.active) return;
    setNotice(null);

    const parsedMaxW = maxWidthInput.trim() ? Number.parseInt(maxWidthInput, 10) : undefined;
    const parsedMaxH = maxHeightInput.trim() ? Number.parseInt(maxHeightInput, 10) : undefined;

    if (
      (parsedMaxW !== undefined && (Number.isNaN(parsedMaxW) || parsedMaxW <= 0)) ||
      (parsedMaxH !== undefined && (Number.isNaN(parsedMaxH) || parsedMaxH <= 0))
    ) {
      setNotice('INVALID DIMENSIONS: Max width and max height must be positive integers.');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    const ext = formatToExtension(format);
    const outItems: ReceiptItem[] = [];

    try {
      for (let i = 0; i < files.length; i += 1) {
        throwIfAborted(controller.signal);
        const file = files[i];
        setProgress({
          active: true,
          label: `CONVERTING ${file.name.toUpperCase()} (${i + 1} / ${files.length})`,
          current: i,
          total: files.length
        });

        const res = await convertImageFile(
          file,
          {
            format,
            quality,
            maxWidth: parsedMaxW,
            maxHeight: parsedMaxH,
            backgroundColor
          },
          (status) => {
            setProgress({
              active: true,
              label: status,
              current: i,
              total: files.length
            });
          }
        );
        throwIfAborted(controller.signal);

        const delta = formatCompressionDelta(file.size, res.blob.size);
        const dimSummary =
          res.originalWidth === res.width && res.originalHeight === res.height
            ? `${res.width}×${res.height} · ${delta.formatted}`
            : `${res.originalWidth}×${res.originalHeight} → ${res.width}×${res.height} · ${delta.formatted}`;

        outItems.push({
          id: crypto.randomUUID(),
          filename: `${stripExtension(file.name)}.${ext}`,
          beforeBytes: file.size,
          afterBytes: res.blob.size,
          summaryNote: dimSummary,
          blob: res.blob
        });

        setProgress({
          active: true,
          label: `CONVERTED ${i + 1} / ${files.length}`,
          current: i + 1,
          total: files.length
        });
        await yieldToMain();
      }

      setReceipts((prev) => [...outItems, ...prev]);
    } catch (err) {
      if (isAbortError(err)) setNotice('OPERATION CANCELLED: Batch conversion aborted.');
      else setNotice(err instanceof Error ? err.message : 'Batch image conversion failed.');
    } finally {
      abortRef.current = null;
      setProgress({ active: false, label: '', current: 0, total: 0 });
    }
  };

  const renameReceipt = (id: string, nextFilename: string) => {
    setReceipts((prev) => prev.map((r) => (r.id === id ? { ...r, filename: nextFilename } : r)));
  };

  const previewDelta = preview ? formatCompressionDelta(preview.origBytes, preview.outBytes) : null;

  return (
    <div className="space-y-6">
      <div className="border-b border-rule pb-3">
        <h2 className="font-serif font-bold text-2xl text-ink">Image Convert</h2>
        <p className="text-sm text-graphite mt-0.5">
          Batch convert PNG, JPG, WebP, and iOS HEIC/HEIF images with live visual quality preview, aspect-locked resizing, and JPG flattening.
        </p>
      </div>

      {notice && (
        <div role="alert" className="border border-stamp bg-surface px-4 py-3 font-ledger text-xs text-ink">
          <span className="text-stamp mr-2">●</span>
          {notice}
        </div>
      )}

      <DropZone
        id="convert-dropzone"
        accept="image/*,.heic,.heif"
        multiple
        enablePaste
        compact={files.length > 0}
        title={files.length > 0 ? 'Add more images to batch queue' : 'Drop PNG, JPG, WebP, or HEIC/HEIF files'}
        subtitle="HEIC DECODER LAZY-LOADED ON DEMAND · BATCH ZIP EXPORT"
        specimenLabel="LOAD 2 SPECIMEN IMAGES"
        onSpecimen={async () => {
          const a = await createSpecimenImage('plate-a');
          const b = await createSpecimenImage('plate-b');
          handleFiles([a, b]);
        }}
        onFiles={handleFiles}
      />

      {files.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
          <div className="space-y-4">
            {/* Live Visual Quality Preview */}
            {!isHeicFile(files[0]) && (
              <div className="border border-ink bg-paper">
                <div className="bg-surface border-b border-ink px-4 py-2 flex items-center justify-between gap-2 font-ledger text-xs">
                  <span>
                    VISUAL QUALITY PREVIEW · <strong>{files[0].name}</strong>
                  </span>
                  <button
                    id="convert-preview-toggle"
                    type="button"
                    onClick={() => setShowPreview((v) => !v)}
                    className="uppercase border border-ink bg-paper px-2 py-0.5 text-[11px] hover:bg-ink hover:text-paper cursor-pointer"
                  >
                    {showPreview ? 'HIDE' : 'SHOW'}
                  </button>
                </div>

                {showPreview && (
                  <div className="p-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <div className="flex justify-between font-ledger text-[11px] text-graphite">
                        <span>ORIGINAL</span>
                        <span>{formatBytes(files[0].size)}</span>
                      </div>
                      <div className="aspect-[16/10] border border-rule bg-surface flex items-center justify-center overflow-hidden p-1.5">
                        {preview?.origUrl ? (
                          <img
                            src={preview.origUrl}
                            alt="Original preview"
                            className="max-w-full max-h-full object-contain"
                          />
                        ) : (
                          <span className="font-ledger text-[11px] text-graphite">LOADING...</span>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex justify-between font-ledger text-[11px]">
                        <span className="text-ink">
                          {formatToExtension(format).toUpperCase()}{' '}
                          {preview ? `(${preview.width}×${preview.height})` : ''}
                        </span>
                        <span className="text-ink font-semibold">
                          {previewLoading || !preview
                            ? 'ENCODING...'
                            : `${formatBytes(preview.outBytes)} (${previewDelta?.formatted})`}
                        </span>
                      </div>
                      <div className="aspect-[16/10] border border-ink bg-surface flex items-center justify-center overflow-hidden p-1.5">
                        {preview?.outUrl ? (
                          <img
                            src={preview.outUrl}
                            alt="Converted preview"
                            className="max-w-full max-h-full object-contain"
                          />
                        ) : (
                          <span className="font-ledger text-[11px] text-graphite">ENCODING...</span>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Batch Queue */}
            <div className="border border-ink bg-paper">
              <div className="bg-surface border-b border-ink px-4 py-2 flex items-center justify-between font-ledger text-xs">
                <span>BATCH QUEUE ({files.length})</span>
                <button
                  type="button"
                  onClick={() => setFiles([])}
                  className="uppercase hover:text-stamp cursor-pointer"
                >
                  CLEAR QUEUE
                </button>
              </div>
              <ul className="divide-y divide-rule">
                {files.map((file, idx) => (
                  <li
                    key={`${file.name}-${idx}`}
                    className="px-4 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="font-ledger text-xs text-ink truncate">{file.name}</p>
                      <p className="font-ledger text-[11px] text-graphite">
                        {formatBytes(file.size)}
                        {isHeicFile(file) ? ' · HEIC/HEIF (LAZY DECODER)' : ` · ${file.type || 'IMAGE'}`}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeFile(idx)}
                      aria-label={`Remove ${file.name}`}
                      className="font-ledger text-xs px-2 py-1 border border-ink bg-paper hover:border-stamp hover:text-stamp cursor-pointer"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Conversion Controls */}
          <aside className="border border-ink bg-surface p-4 space-y-4">
            <h3 className="font-ledger text-xs font-semibold uppercase tracking-widest border-b border-ink pb-2">
              OUTPUT SETTINGS
            </h3>

            <div className="space-y-1.5">
              <span className="block font-ledger text-[11px] uppercase tracking-wider text-graphite">
                OUTPUT FORMAT
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'image/jpeg', label: 'JPG' },
                    { id: 'image/png', label: 'PNG' },
                    { id: 'image/webp', label: 'WEBP' }
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFormat(opt.id)}
                    className={[
                      'font-ledger text-xs py-2 border border-ink cursor-pointer',
                      format === opt.id ? 'bg-ink text-paper' : 'bg-paper text-ink'
                    ].join(' ')}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {format !== 'image/png' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between font-ledger text-xs">
                  <label htmlFor="convert-quality" className="uppercase tracking-wider text-graphite">
                    QUALITY
                  </label>
                  <span className="font-semibold text-ink">{Math.round(quality * 100)}%</span>
                </div>
                <input
                  id="convert-quality"
                  type="range"
                  min="0.20"
                  max="1.00"
                  step="0.01"
                  value={quality}
                  onChange={(e) => setQuality(Number.parseFloat(e.target.value))}
                />
              </div>
            )}

            <div className="space-y-1.5 border-t border-rule pt-3">
              <span className="block font-ledger text-[11px] uppercase tracking-wider text-graphite">
                MAX RESIZE BOUNDS (ASPECT PRESERVED)
              </span>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="convert-max-w" className="block font-ledger text-[10px] text-graphite mb-1">
                    MAX WIDTH (PX)
                  </label>
                  <input
                    id="convert-max-w"
                    type="number"
                    min="1"
                    placeholder="ORIGINAL"
                    value={maxWidthInput}
                    onChange={(e) => setMaxWidthInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-ink bg-paper font-ledger text-xs text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="convert-max-h" className="block font-ledger text-[10px] text-graphite mb-1">
                    MAX HEIGHT (PX)
                  </label>
                  <input
                    id="convert-max-h"
                    type="number"
                    min="1"
                    placeholder="ORIGINAL"
                    value={maxHeightInput}
                    onChange={(e) => setMaxHeightInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-ink bg-paper font-ledger text-xs text-ink"
                  />
                </div>
              </div>
            </div>

            {format === 'image/jpeg' && (
              <div className="space-y-1.5 border-t border-rule pt-3">
                <label
                  htmlFor="convert-bg-color"
                  className="block font-ledger text-[11px] uppercase tracking-wider text-graphite"
                >
                  TRANSPARENCY FLATTEN FILL
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="convert-bg-color"
                    type="color"
                    value={backgroundColor}
                    onChange={(e) => setBackgroundColor(e.target.value.toUpperCase())}
                    className="w-9 h-9 border border-ink bg-paper p-0.5 cursor-pointer"
                  />
                  <input
                    type="text"
                    value={backgroundColor}
                    onChange={(e) => setBackgroundColor(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 border border-ink bg-paper font-ledger text-xs text-ink uppercase"
                  />
                </div>
              </div>
            )}

            <button
              id="convert-run-btn"
              type="button"
              disabled={progress.active}
              onClick={runBatchConvert}
              className="w-full font-ledger text-xs uppercase tracking-widest px-4 py-2.5 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink disabled:opacity-40 cursor-pointer"
            >
              {progress.active
                ? 'PROCESSING...'
                : `CONVERT ${files.length} ${files.length === 1 ? 'IMAGE' : 'IMAGES'} → ${formatToExtension(format).toUpperCase()}`}
            </button>
          </aside>
        </div>
      )}

      <ProgressLedger progress={progress} onAbort={() => abortRef.current?.abort()} />

      <ReceiptLedger
        items={receipts}
        zipFilename={`paperbench-converted-${formatToExtension(format)}.zip`}
        currentTool="image-convert"
        onRename={renameReceipt}
        onSendToTool={onSendToTool}
        onClear={() => setReceipts([])}
      />
    </div>
  );
}
