import { useCallback, useEffect, useRef, useState } from 'react';
import { DropZone } from '../DropZone.tsx';
import { ProgressLedger } from '../ProgressLedger.tsx';
import { ReceiptLedger } from '../ReceiptLedger.tsx';
import type { ProgressState, ReceiptItem, ToolProps } from '../../types.ts';
import { formatBytes, isAbortError, parsePageRange, stripExtension } from '../../lib/format.ts';
import { isHeicFile } from '../../lib/heic.ts';
import { formatToExtension, type OutputImageFormat } from '../../lib/imageEngine.ts';
import {
  EncryptedPdfError,
  compileImagesToPdf,
  loadUnencryptedPdf,
  openPdfRenderer,
  readFileAsBytes,
  renderPdfToImages,
  type PdfMarginPreset,
  type PdfPageSizePreset
} from '../../lib/pdfEngine.ts';
import { createSpecimenImage, createSpecimenPdf } from '../../lib/samples.ts';

type SubMode = 'images-to-pdf' | 'pdf-to-images';

interface QueuedImage {
  id: string;
  file: File;
  previewUrl: string | null;
  isHeic: boolean;
}

export function PdfImagesTool({ handoff, onConsumeHandoff, onSendToTool }: ToolProps) {
  const [subMode, setSubMode] = useState<SubMode>('images-to-pdf');

  // Images -> PDF state
  const [imgQueue, setImgQueue] = useState<QueuedImage[]>([]);
  const [pageSize, setPageSize] = useState<PdfPageSizePreset>('a4');
  const [margin, setMargin] = useState<PdfMarginPreset>('compact');
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  // PDF -> Images state
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState(0);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [unlockedPassword, setUnlockedPassword] = useState<string | undefined>(undefined);
  const [imgFormat, setImgFormat] = useState<OutputImageFormat>('image/png');
  const [scale, setScale] = useState<number>(1.5);
  const [rangeText, setRangeText] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressState>({
    active: false,
    label: '',
    current: 0,
    total: 0
  });
  const [receipts, setReceipts] = useState<ReceiptItem[]>([]);

  const previewUrlsRef = useRef<Set<string>>(new Set());
  const abortRef = useRef<AbortController | null>(null);

  const revokePreviews = useCallback(() => {
    for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
    previewUrlsRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      revokePreviews();
    };
  }, [revokePreviews]);

  const handleAddImages = useCallback((files: File[]) => {
    const valid = files.filter((f) => f.type.startsWith('image/') || isHeicFile(f));
    if (valid.length === 0) {
      setNotice('UNSUPPORTED FILE: Drop PNG, JPG, WebP, or HEIC images.');
      return;
    }
    setNotice(null);
    const items: QueuedImage[] = valid.map((file) => {
      const heic = isHeicFile(file);
      let previewUrl: string | null = null;
      if (!heic) {
        previewUrl = URL.createObjectURL(file);
        previewUrlsRef.current.add(previewUrl);
      }
      return { id: crypto.randomUUID(), file, previewUrl, isHeic: heic };
    });
    setImgQueue((prev) => [...prev, ...items]);
  }, []);

  const handleSelectPdf = useCallback(async (files: File[]) => {
    const file = files.find(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (!file) {
      setNotice('UNSUPPORTED FILE: Select a .PDF document.');
      return;
    }
    setNotice(null);
    setRangeError(null);
    setNeedsPassword(false);
    setPasswordInput('');
    setUnlockedPassword(undefined);

    try {
      const bytes = await readFileAsBytes(file);
      try {
        const doc = await loadUnencryptedPdf(bytes, file.name);
        setPdfFile(file);
        setPdfBytes(bytes);
        setPdfPageCount(doc.getPageCount());
        setRangeText('');
      } catch (err) {
        if (err instanceof EncryptedPdfError) {
          setPdfFile(file);
          setPdfBytes(bytes);
          setPdfPageCount(0);
          setNeedsPassword(true);
          setNotice(
            `ENCRYPTED PDF DETECTED: Enter your password for "${file.name}" below to render pages locally in RAM.`
          );
        } else {
          throw err;
        }
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to read PDF.');
      setPdfFile(null);
      setPdfBytes(null);
      setPdfPageCount(0);
    }
  }, []);

  useEffect(() => {
    if (!handoff) return;
    const f = handoff.file;
    queueMicrotask(() => {
      onConsumeHandoff?.();
      if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
        setSubMode('pdf-to-images');
        void handleSelectPdf([f]);
      } else {
        setSubMode('images-to-pdf');
        handleAddImages([f]);
      }
    });
  }, [handoff, onConsumeHandoff, handleAddImages, handleSelectPdf]);

  const handleUnlockPdf = async () => {
    if (!pdfFile || !pdfBytes || !passwordInput) return;
    setNotice(null);
    try {
      const handle = await openPdfRenderer(pdfBytes, pdfFile.name, passwordInput);
      const count = handle.numPages;
      await handle.destroy();
      setPdfPageCount(count);
      setUnlockedPassword(passwordInput);
      setNeedsPassword(false);
    } catch {
      setNotice('INCORRECT PASSWORD: Could not unlock PDF locally.');
    }
  };

  const moveQueuedImage = (from: number, to: number) => {
    if (from === to || to < 0 || to >= imgQueue.length) return;
    setImgQueue((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  const removeQueuedImage = (idx: number) => {
    setImgQueue((prev) => {
      const target = prev[idx];
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
        previewUrlsRef.current.delete(target.previewUrl);
      }
      return prev.filter((_, i) => i !== idx);
    });
  };

  const handleCompileImagesToPdf = async () => {
    if (imgQueue.length === 0 || progress.active) return;
    setNotice(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const totalIn = imgQueue.reduce((s, it) => s + it.file.size, 0);
      const pdfOutBytes = await compileImagesToPdf(
        imgQueue.map((it) => it.file),
        { pageSize, margin },
        (current, total, status) =>
          setProgress({
            active: true,
            label: status || `COMPILING PAGE ${current} / ${total}`,
            current,
            total
          }),
        controller.signal
      );
      const blob = new Blob([new Uint8Array(pdfOutBytes)], { type: 'application/pdf' });
      setReceipts((prev) => [
        {
          id: crypto.randomUUID(),
          filename: `paperbench-images-${imgQueue.length}p.pdf`,
          beforeBytes: totalIn,
          afterBytes: blob.size,
          summaryNote: `${imgQueue.length} ${imgQueue.length === 1 ? 'PAGE' : 'PAGES'} · ${pageSize.toUpperCase()}`,
          blob
        },
        ...prev
      ]);
    } catch (err) {
      if (isAbortError(err)) setNotice('OPERATION CANCELLED: PDF compilation aborted.');
      else setNotice(err instanceof Error ? err.message : 'Failed to compile PDF from images.');
    } finally {
      abortRef.current = null;
      setProgress({ active: false, label: '', current: 0, total: 0 });
    }
  };

  const handleRenderPdfToImages = async () => {
    if (!pdfFile || !pdfBytes || progress.active || needsPassword) return;
    setNotice(null);
    setRangeError(null);

    let pageIndices: number[] | undefined;
    if (rangeText.trim()) {
      const parsed = parsePageRange(rangeText, pdfPageCount);
      if (!parsed.ok) {
        setRangeError(parsed.error);
        return;
      }
      pageIndices = parsed.indices;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const rendered = await renderPdfToImages(
        pdfBytes,
        {
          format: imgFormat,
          quality: 0.9,
          scale,
          pageIndices,
          password: unlockedPassword
        },
        pdfFile.name,
        (current, total) =>
          setProgress({
            active: true,
            label: `RENDERING PAGE ${current} / ${total}`,
            current,
            total
          }),
        controller.signal
      );
      const base = stripExtension(pdfFile.name);
      const ext = formatToExtension(imgFormat);
      const newItems: ReceiptItem[] = rendered.map((r) => ({
        id: crypto.randomUUID(),
        filename: `${base}-p${String(r.pageNumber).padStart(3, '0')}.${ext}`,
        beforeBytes: 0,
        afterBytes: r.blob.size,
        summaryNote: `${r.width}×${r.height} PX · ${scale}X`,
        blob: r.blob
      }));
      setReceipts((prev) => [...newItems, ...prev]);
    } catch (err) {
      if (isAbortError(err)) setNotice('OPERATION CANCELLED: Page export aborted.');
      else setNotice(err instanceof Error ? err.message : 'Failed to render PDF pages.');
    } finally {
      abortRef.current = null;
      setProgress({ active: false, label: '', current: 0, total: 0 });
    }
  };

  const renameReceipt = (id: string, nextFilename: string) => {
    setReceipts((prev) => prev.map((r) => (r.id === id ? { ...r, filename: nextFilename } : r)));
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-rule pb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif font-bold text-2xl text-ink">PDF ↔ Images</h2>
          <p className="text-sm text-graphite mt-0.5">
            Bind PNG, JPG, WebP, or HEIC images into a PDF, or rasterize PDF pages into downloadable images.
          </p>
        </div>

        <div className="inline-flex border border-ink">
          <button
            id="submode-images-to-pdf"
            type="button"
            onClick={() => {
              setSubMode('images-to-pdf');
              setNotice(null);
            }}
            className={[
              'font-ledger text-xs uppercase tracking-wider px-3.5 py-2 cursor-pointer border-r border-ink',
              subMode === 'images-to-pdf' ? 'bg-ink text-paper' : 'bg-paper text-ink hover:bg-surface'
            ].join(' ')}
          >
            IMAGES → PDF
          </button>
          <button
            id="submode-pdf-to-images"
            type="button"
            onClick={() => {
              setSubMode('pdf-to-images');
              setNotice(null);
            }}
            className={[
              'font-ledger text-xs uppercase tracking-wider px-3.5 py-2 cursor-pointer',
              subMode === 'pdf-to-images' ? 'bg-ink text-paper' : 'bg-paper text-ink hover:bg-surface'
            ].join(' ')}
          >
            PDF → IMAGES
          </button>
        </div>
      </div>

      {notice && (
        <div role="alert" className="border border-stamp bg-surface px-4 py-3 font-ledger text-xs text-ink">
          <span className="text-stamp mr-2">●</span>
          {notice}
        </div>
      )}

      {subMode === 'images-to-pdf' ? (
        <div className="space-y-5">
          <DropZone
            id="img2pdf-dropzone"
            accept="image/*,.heic,.heif"
            multiple
            enablePaste
            compact={imgQueue.length > 0}
            title={imgQueue.length > 0 ? 'Add more images to sequence' : 'Drop PNG, JPG, WebP, or HEIC images'}
            subtitle="REORDER SHEETS BEFORE COMPILING INTO A SINGLE PDF"
            specimenLabel="LOAD 2 SPECIMEN IMAGES"
            onSpecimen={async () => {
              const a = await createSpecimenImage('plate-a');
              const b = await createSpecimenImage('plate-b');
              handleAddImages([a, b]);
            }}
            onFiles={handleAddImages}
          />

          {imgQueue.length > 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-6 items-start">
              <ul className="border border-ink divide-y divide-rule bg-paper">
                {imgQueue.map((item, idx) => (
                  <li
                    key={item.id}
                    draggable
                    onDragStart={() => setDragIdx(idx)}
                    onDragEnd={() => setDragIdx(null)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragIdx !== null && dragIdx !== idx) moveQueuedImage(dragIdx, idx);
                      setDragIdx(null);
                    }}
                    className={['px-3 py-2.5 flex items-center gap-3', dragIdx === idx ? 'bg-surface' : 'bg-paper'].join(' ')}
                  >
                    <span className="font-ledger text-xs text-graphite w-7">#{idx + 1}</span>
                    <div className="w-11 h-11 border border-rule bg-surface shrink-0 flex items-center justify-center overflow-hidden font-ledger text-[10px] text-graphite">
                      {item.previewUrl ? (
                        <img src={item.previewUrl} alt={item.file.name} className="w-full h-full object-cover" />
                      ) : (
                        'HEIC'
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-ledger text-xs text-ink truncate">{item.file.name}</p>
                      <p className="font-ledger text-[11px] text-graphite">
                        {formatBytes(item.file.size)}
                        {item.isHeic ? ' · LAZY HEIC DECODE ON COMPILE' : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 font-ledger text-xs">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveQueuedImage(idx, idx - 1)}
                        className="px-2 py-1 border border-ink bg-paper hover:bg-ink hover:text-paper disabled:opacity-35 cursor-pointer"
                        aria-label="Move image up"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={idx === imgQueue.length - 1}
                        onClick={() => moveQueuedImage(idx, idx + 1)}
                        className="px-2 py-1 border border-ink bg-paper hover:bg-ink hover:text-paper disabled:opacity-35 cursor-pointer"
                        aria-label="Move image down"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={() => removeQueuedImage(idx)}
                        className="px-2 py-1 border border-ink bg-paper hover:border-stamp hover:text-stamp cursor-pointer"
                        aria-label="Remove image"
                      >
                        ×
                      </button>
                    </div>
                  </li>
                ))}
              </ul>

              <aside className="border border-ink bg-surface p-4 space-y-4">
                <h3 className="font-ledger text-xs font-semibold uppercase tracking-widest border-b border-ink pb-2">
                  PAGE LAYOUT
                </h3>

                <div className="space-y-1.5">
                  <span className="block font-ledger text-[11px] uppercase tracking-wider text-graphite">
                    PAGE SIZING
                  </span>
                  <div className="grid grid-cols-1 gap-1.5">
                    {(
                      [
                        { id: 'fit', label: 'FIT TO IMAGE' },
                        { id: 'a4', label: 'A4 PORTRAIT' },
                        { id: 'letter', label: 'LETTER' }
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPageSize(opt.id)}
                        className={[
                          'font-ledger text-xs px-3 py-2 border border-ink text-left cursor-pointer',
                          pageSize === opt.id ? 'bg-ink text-paper' : 'bg-paper text-ink hover:bg-surface'
                        ].join(' ')}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="block font-ledger text-[11px] uppercase tracking-wider text-graphite">
                    MARGIN
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'none', label: '0PX' },
                        { id: 'compact', label: 'COMPACT' },
                        { id: 'standard', label: 'STANDARD' }
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setMargin(opt.id)}
                        className={[
                          'font-ledger text-[11px] py-1.5 border border-ink cursor-pointer',
                          margin === opt.id ? 'bg-ink text-paper' : 'bg-paper text-ink hover:bg-surface'
                        ].join(' ')}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  id="img2pdf-compile-btn"
                  type="button"
                  disabled={progress.active}
                  onClick={handleCompileImagesToPdf}
                  className="w-full font-ledger text-xs uppercase tracking-wider px-4 py-2.5 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink disabled:opacity-40 cursor-pointer"
                >
                  COMPILE PDF ({imgQueue.length} {imgQueue.length === 1 ? 'PAGE' : 'PAGES'})
                </button>

                <button
                  type="button"
                  onClick={() => {
                    revokePreviews();
                    setImgQueue([]);
                  }}
                  className="w-full font-ledger text-xs uppercase tracking-wider px-3 py-1.5 border border-ink bg-paper text-ink hover:border-stamp hover:text-stamp cursor-pointer"
                >
                  CLEAR QUEUE
                </button>
              </aside>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {!pdfFile ? (
            <DropZone
              id="pdf2img-dropzone"
              accept=".pdf,application/pdf"
              multiple={false}
              title="Drop a PDF to export pages as PNG, JPG, or WebP"
              subtitle="LOCAL WORKER RASTERIZER · 1X / 1.5X / 2X DPI SCALING"
              specimenLabel="LOAD SPECIMEN PDF"
              onSpecimen={async () => {
                const sample = await createSpecimenPdf('dossier');
                await handleSelectPdf([sample]);
              }}
              onFiles={handleSelectPdf}
            />
          ) : (
            <div className="space-y-4">
              <div className="border border-ink bg-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="font-ledger text-xs">
                  <span className="font-semibold text-ink">{pdfFile.name}</span>
                  <span className="text-graphite ml-3">
                    {pdfPageCount > 0 ? `${pdfPageCount} PAGES · ` : ''}
                    {formatBytes(pdfFile.size)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    abortRef.current?.abort();
                    setPdfFile(null);
                    setPdfBytes(null);
                    setPdfPageCount(0);
                    setNeedsPassword(false);
                    setPasswordInput('');
                    setUnlockedPassword(undefined);
                    setRangeText('');
                    setRangeError(null);
                  }}
                  className="font-ledger text-xs uppercase tracking-wider px-3 py-1.5 border border-ink bg-paper text-ink hover:border-stamp hover:text-stamp cursor-pointer"
                >
                  SWITCH PDF
                </button>
              </div>

              {needsPassword ? (
                <div className="border border-ink bg-surface p-4 space-y-3">
                  <label
                    htmlFor="pdf2img-password"
                    className="block font-ledger text-xs uppercase tracking-wider text-ink"
                  >
                    ENTER PDF PASSWORD (LOCAL RAM ONLY)
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <input
                      id="pdf2img-password"
                      type="password"
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleUnlockPdf();
                      }}
                      placeholder="Document password"
                      className="flex-1 min-w-[200px] px-3 py-2 border border-ink bg-paper font-ledger text-xs text-ink"
                    />
                    <button
                      type="button"
                      onClick={handleUnlockPdf}
                      className="font-ledger text-xs uppercase tracking-wider px-4 py-2 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink cursor-pointer"
                    >
                      UNLOCK LOCALLY
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="border border-ink bg-surface p-4 grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="space-y-1.5">
                      <span className="block font-ledger text-[11px] uppercase tracking-wider text-graphite">
                        OUTPUT FORMAT
                      </span>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'image/png', label: 'PNG' },
                            { id: 'image/jpeg', label: 'JPG' },
                            { id: 'image/webp', label: 'WEBP' }
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setImgFormat(opt.id)}
                            className={[
                              'font-ledger text-xs py-2 border border-ink cursor-pointer',
                              imgFormat === opt.id ? 'bg-ink text-paper' : 'bg-paper text-ink'
                            ].join(' ')}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="block font-ledger text-[11px] uppercase tracking-wider text-graphite">
                        DPI SCALE
                      </span>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[1, 1.5, 2].map((s) => (
                          <button
                            key={s}
                            type="button"
                            onClick={() => setScale(s)}
                            className={[
                              'font-ledger text-xs py-2 border border-ink cursor-pointer',
                              scale === s ? 'bg-ink text-paper' : 'bg-paper text-ink'
                            ].join(' ')}
                          >
                            {s}X ({Math.round(s * 72)})
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="pdf2img-range"
                        className="block font-ledger text-[11px] uppercase tracking-wider text-graphite"
                      >
                        PAGE RANGE (BLANK = ALL)
                      </label>
                      <input
                        id="pdf2img-range"
                        type="text"
                        value={rangeText}
                        onChange={(e) => {
                          setRangeText(e.target.value);
                          if (rangeError) setRangeError(null);
                        }}
                        placeholder={`1-${pdfPageCount}`}
                        className="w-full px-3 py-2 border border-ink bg-paper font-ledger text-xs text-ink"
                      />
                      {rangeError && <p className="font-ledger text-[11px] text-stamp">{rangeError}</p>}
                    </div>
                  </div>

                  <button
                    id="pdf2img-export-btn"
                    type="button"
                    disabled={progress.active}
                    onClick={handleRenderPdfToImages}
                    className="font-ledger text-xs uppercase tracking-widest px-6 py-3 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink disabled:opacity-40 cursor-pointer"
                  >
                    {progress.active ? 'RASTERIZING PAGES...' : 'EXPORT PDF PAGES AS IMAGES'}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      <ProgressLedger progress={progress} onAbort={() => abortRef.current?.abort()} />

      <ReceiptLedger
        items={receipts}
        zipFilename={
          subMode === 'pdf-to-images' ? 'paperbench-pdf-images.zip' : 'paperbench-pdfs.zip'
        }
        currentTool="pdf-images"
        onRename={renameReceipt}
        onSendToTool={onSendToTool}
        onClear={() => setReceipts([])}
      />
    </div>
  );
}
