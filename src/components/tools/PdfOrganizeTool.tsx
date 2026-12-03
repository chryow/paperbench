import { useCallback, useEffect, useRef, useState } from 'react';
import { DropZone } from '../DropZone.tsx';
import { ProgressLedger } from '../ProgressLedger.tsx';
import { ReceiptLedger } from '../ReceiptLedger.tsx';
import type { ProgressState, ReceiptItem, ToolProps } from '../../types.ts';
import {
  formatBytes,
  isAbortError,
  parsePageRange,
  stripExtension,
  yieldToMain
} from '../../lib/format.ts';
import { buildZipBlob } from '../../lib/download.ts';
import {
  EncryptedPdfError,
  buildPdfFromPagePlan,
  loadUnencryptedPdf,
  openPdfRenderer,
  readFileAsBytes,
  renderPdfHighResPreviewUrl,
  renderPdfThumbnailBlobUrl,
  splitPlanIntoSinglePagePdfs
} from '../../lib/pdfEngine.ts';
import { createSpecimenPdf } from '../../lib/samples.ts';

interface PdfSourceRecord {
  id: string;
  filename: string;
  size: number;
  bytes: Uint8Array;
}

interface OrganizedPage {
  id: string;
  sourceId: string;
  sourceName: string;
  pageIndex: number; // 0-based
  thumbUrl: string;
  rotationDelta: number;
  selected: boolean;
}

interface ZoomState {
  title: string;
  url: string | null;
  loading: boolean;
}

export function PdfOrganizeTool({ handoff, onConsumeHandoff, onSendToTool }: ToolProps) {
  const [sources, setSources] = useState<PdfSourceRecord[]>([]);
  const [pages, setPages] = useState<OrganizedPage[]>([]);
  const [rangeInput, setRangeInput] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [zoom, setZoom] = useState<ZoomState | null>(null);
  const [progress, setProgress] = useState<ProgressState>({
    active: false,
    label: '',
    current: 0,
    total: 0
  });
  const [receipts, setReceipts] = useState<ReceiptItem[]>([]);

  const thumbUrlsRef = useRef<Set<string>>(new Set());
  const zoomUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const revokeAllThumbs = useCallback(() => {
    for (const url of thumbUrlsRef.current) URL.revokeObjectURL(url);
    thumbUrlsRef.current.clear();
  }, []);

  const closeZoom = useCallback(() => {
    if (zoomUrlRef.current) {
      URL.revokeObjectURL(zoomUrlRef.current);
      zoomUrlRef.current = null;
    }
    setZoom(null);
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      revokeAllThumbs();
      if (zoomUrlRef.current) URL.revokeObjectURL(zoomUrlRef.current);
    };
  }, [revokeAllThumbs]);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeZoom();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom, closeZoom]);

  const handleAbort = () => {
    abortRef.current?.abort();
  };

  const handleFiles = useCallback(async (files: File[]) => {
    const pdfFiles = files.filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (pdfFiles.length === 0) {
      setNotice('UNSUPPORTED FILE: Drop one or more .PDF documents.');
      return;
    }

    setNotice(null);
    setRangeError(null);

    const controller = new AbortController();
    abortRef.current = controller;

    for (const file of pdfFiles) {
      if (controller.signal.aborted) break;
      try {
        setProgress({
          active: true,
          label: `LOADING ${file.name.toUpperCase()}`,
          current: 0,
          total: 0
        });
        const bytes = await readFileAsBytes(file);
        await loadUnencryptedPdf(bytes, file.name);

        const handle = await openPdfRenderer(bytes, file.name);
        const sourceId = crypto.randomUUID();
        const nextSource: PdfSourceRecord = {
          id: sourceId,
          filename: file.name,
          size: file.size,
          bytes
        };

        const renderedPages: OrganizedPage[] = [];
        try {
          const total = handle.numPages;
          for (let p = 1; p <= total; p += 1) {
            if (controller.signal.aborted) {
              for (const rp of renderedPages) {
                URL.revokeObjectURL(rp.thumbUrl);
                thumbUrlsRef.current.delete(rp.thumbUrl);
              }
              throw new DOMException('Aborted', 'AbortError');
            }
            setProgress({
              active: true,
              label: `RENDERING ${file.name.toUpperCase()} · PAGE ${p} / ${total}`,
              current: p,
              total
            });
            const thumbUrl = await renderPdfThumbnailBlobUrl(handle, p, 190);
            thumbUrlsRef.current.add(thumbUrl);
            renderedPages.push({
              id: crypto.randomUUID(),
              sourceId,
              sourceName: file.name,
              pageIndex: p - 1,
              thumbUrl,
              rotationDelta: 0,
              selected: true
            });
            if (p % 4 === 0) await yieldToMain();
          }
        } finally {
          await handle.destroy();
        }

        setSources((prev) => [...prev, nextSource]);
        setPages((prev) => [...prev, ...renderedPages]);
      } catch (err) {
        if (isAbortError(err)) {
          setNotice('OPERATION CANCELLED: Thumbnail rendering aborted.');
          break;
        } else if (err instanceof EncryptedPdfError) {
          setNotice(`ENCRYPTED PDF DETECTED: ${err.message}`);
        } else {
          const msg = err instanceof Error ? err.message : 'Unknown PDF error.';
          setNotice(`FAILED TO OPEN "${file.name}": ${msg}`);
        }
      }
    }

    abortRef.current = null;
    setProgress({ active: false, label: '', current: 0, total: 0 });
  }, []);

  useEffect(() => {
    if (!handoff) return;
    const f = handoff.file;
    queueMicrotask(() => {
      onConsumeHandoff?.();
      void handleFiles([f]);
    });
  }, [handoff, onConsumeHandoff, handleFiles]);

  const handleLoadSpecimens = async () => {
    const f1 = await createSpecimenPdf('dossier');
    const f2 = await createSpecimenPdf('appendix');
    await handleFiles([f1, f2]);
  };

  const movePage = (from: number, to: number) => {
    if (from === to || to < 0 || to >= pages.length) return;
    setPages((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  const rotatePage = (idx: number) => {
    setPages((prev) =>
      prev.map((p, i) => (i === idx ? { ...p, rotationDelta: (p.rotationDelta + 90) % 360 } : p))
    );
  };

  const deletePage = (idx: number) => {
    setPages((prev) => {
      const target = prev[idx];
      if (target) {
        URL.revokeObjectURL(target.thumbUrl);
        thumbUrlsRef.current.delete(target.thumbUrl);
      }
      return prev.filter((_, i) => i !== idx);
    });
  };

  const toggleSelect = (idx: number) => {
    setPages((prev) => prev.map((p, i) => (i === idx ? { ...p, selected: !p.selected } : p)));
  };

  const setAllSelected = (selected: boolean) => {
    setPages((prev) => prev.map((p) => ({ ...p, selected })));
  };

  const rotateSelected = () => {
    setPages((prev) =>
      prev.map((p) => (p.selected ? { ...p, rotationDelta: (p.rotationDelta + 90) % 360 } : p))
    );
  };

  const deleteSelected = () => {
    setPages((prev) => {
      for (const p of prev) {
        if (p.selected) {
          URL.revokeObjectURL(p.thumbUrl);
          thumbUrlsRef.current.delete(p.thumbUrl);
        }
      }
      return prev.filter((p) => !p.selected);
    });
  };

  const reverseOrder = () => {
    setPages((prev) => [...prev].reverse());
  };

  const openPageZoom = async (page: OrganizedPage, visualIdx: number) => {
    const src = sources.find((s) => s.id === page.sourceId);
    if (!src) return;
    closeZoom();
    setZoom({
      title: `SHEET #${visualIdx + 1} · ${page.sourceName} (ORIG P.${page.pageIndex + 1})`,
      url: null,
      loading: true
    });
    try {
      const url = await renderPdfHighResPreviewUrl(src.bytes, page.pageIndex, page.rotationDelta);
      zoomUrlRef.current = url;
      setZoom({
        title: `SHEET #${visualIdx + 1} · ${page.sourceName} (ORIG P.${page.pageIndex + 1})`,
        url,
        loading: false
      });
    } catch {
      closeZoom();
      setNotice('Could not render zoomed preview for this page.');
    }
  };

  const resetWorkspace = () => {
    abortRef.current?.abort();
    closeZoom();
    revokeAllThumbs();
    setSources([]);
    setPages([]);
    setRangeInput('');
    setRangeError(null);
    setNotice(null);
  };

  const buildSourceMap = (): Map<string, Uint8Array> => {
    const map = new Map<string, Uint8Array>();
    for (const src of sources) map.set(src.id, src.bytes);
    return map;
  };

  const totalSourceBytes = sources.reduce((sum, s) => sum + s.size, 0);
  const selectedPages = pages.filter((p) => p.selected);

  const exportMergedSelected = async () => {
    if (selectedPages.length === 0) {
      setNotice('NO PAGES SELECTED: Select at least one page to merge.');
      return;
    }
    setNotice(null);
    setRangeError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const bytes = await buildPdfFromPagePlan(
        buildSourceMap(),
        selectedPages.map((p) => ({
          sourceId: p.sourceId,
          pageIndex: p.pageIndex,
          rotationDelta: p.rotationDelta
        })),
        (current, total) =>
          setProgress({
            active: true,
            label: `MERGING PAGE ${current} / ${total}`,
            current,
            total
          }),
        controller.signal
      );
      const blob = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
      const base = sources.length === 1 ? stripExtension(sources[0].filename) : 'paperbench-merged';
      setReceipts((prev) => [
        {
          id: crypto.randomUUID(),
          filename: `${base}-organized.pdf`,
          beforeBytes: totalSourceBytes,
          afterBytes: blob.size,
          summaryNote: `${selectedPages.length} ${selectedPages.length === 1 ? 'PAGE' : 'PAGES'} MERGED`,
          blob
        },
        ...prev
      ]);
    } catch (err) {
      if (isAbortError(err)) setNotice('OPERATION CANCELLED: Merge aborted.');
      else setNotice(err instanceof Error ? err.message : 'Failed to build merged PDF.');
    } finally {
      abortRef.current = null;
      setProgress({ active: false, label: '', current: 0, total: 0 });
    }
  };

  const exportPageRange = async () => {
    setNotice(null);
    const parsed = parsePageRange(rangeInput, pages.length);
    if (!parsed.ok) {
      setRangeError(parsed.error);
      return;
    }
    setRangeError(null);
    const chosen = parsed.indices.map((i) => pages[i]);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const bytes = await buildPdfFromPagePlan(
        buildSourceMap(),
        chosen.map((p) => ({
          sourceId: p.sourceId,
          pageIndex: p.pageIndex,
          rotationDelta: p.rotationDelta
        })),
        (current, total) =>
          setProgress({
            active: true,
            label: `EXTRACTING PAGE ${current} / ${total}`,
            current,
            total
          }),
        controller.signal
      );
      const blob = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
      const base = sources.length === 1 ? stripExtension(sources[0].filename) : 'paperbench';
      setReceipts((prev) => [
        {
          id: crypto.randomUUID(),
          filename: `${base}-range.pdf`,
          beforeBytes: totalSourceBytes,
          afterBytes: blob.size,
          summaryNote: `EXTRACTED ${chosen.length} ${chosen.length === 1 ? 'PAGE' : 'PAGES'}`,
          blob
        },
        ...prev
      ]);
    } catch (err) {
      if (isAbortError(err)) setNotice('OPERATION CANCELLED: Extraction aborted.');
      else setNotice(err instanceof Error ? err.message : 'Failed to extract range.');
    } finally {
      abortRef.current = null;
      setProgress({ active: false, label: '', current: 0, total: 0 });
    }
  };

  const exportSplitEveryPageZip = async () => {
    if (pages.length === 0) return;
    setNotice(null);
    setRangeError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const base = sources.length === 1 ? stripExtension(sources[0].filename) : 'paperbench';
      const splitFiles = await splitPlanIntoSinglePagePdfs(
        buildSourceMap(),
        pages.map((p) => ({
          sourceId: p.sourceId,
          pageIndex: p.pageIndex,
          rotationDelta: p.rotationDelta
        })),
        base,
        (current, total) =>
          setProgress({
            active: true,
            label: `SPLITTING PAGE ${current} / ${total}`,
            current,
            total
          }),
        controller.signal
      );
      setProgress({ active: true, label: 'PACKING .ZIP ARCHIVE', current: 1, total: 1, cancellable: false });
      const zipBlob = await buildZipBlob(
        splitFiles.map((f) => ({ name: f.name, data: f.bytes }))
      );
      setReceipts((prev) => [
        {
          id: crypto.randomUUID(),
          filename: `${base}-split-${splitFiles.length}p.zip`,
          beforeBytes: totalSourceBytes,
          afterBytes: zipBlob.size,
          summaryNote: `${splitFiles.length} SINGLE-PAGE PDFS`,
          badge: 'ZIP ARCHIVE',
          blob: zipBlob
        },
        ...prev
      ]);
    } catch (err) {
      if (isAbortError(err)) setNotice('OPERATION CANCELLED: Split aborted.');
      else setNotice(err instanceof Error ? err.message : 'Failed to split PDF pages.');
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
          <h2 className="font-serif font-bold text-2xl text-ink">PDF Organize</h2>
          <p className="text-sm text-graphite mt-0.5">
            Merge multiple PDFs, drag or nudge pages into order, rotate 90°, zoom-inspect sheets, extract ranges, or burst into a ZIP.
          </p>
        </div>
        {pages.length > 0 && (
          <button
            type="button"
            onClick={resetWorkspace}
            className="font-ledger text-xs uppercase tracking-wider px-3 py-1.5 border border-ink bg-paper text-ink hover:border-stamp hover:text-stamp cursor-pointer"
          >
            CLEAR WORKSPACE
          </button>
        )}
      </div>

      {notice && (
        <div
          role="alert"
          className="border border-stamp bg-surface px-4 py-3 font-ledger text-xs text-ink flex items-start justify-between gap-3"
        >
          <div>
            <span className="text-stamp mr-2">●</span>
            {notice}
          </div>
          <button type="button" onClick={() => setNotice(null)} className="underline cursor-pointer shrink-0">
            DISMISS
          </button>
        </div>
      )}

      <DropZone
        id="organize-dropzone"
        accept=".pdf,application/pdf"
        multiple
        compact={pages.length > 0}
        title={pages.length > 0 ? 'Append additional PDF documents' : 'Drop one or more PDF files here'}
        subtitle="LOCAL THUMBNAIL ENGINE · MULTIPLE PDFS MERGED INTO ONE SHEET BOARD"
        specimenLabel="LOAD 2 SPECIMEN PDFS"
        onSpecimen={handleLoadSpecimens}
        onFiles={handleFiles}
      />

      <ProgressLedger progress={progress} onAbort={handleAbort} />

      {pages.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_310px] gap-6 items-start">
          {/* Page Thumbnail Grid */}
          <div className="space-y-3">
            <div className="border border-ink bg-surface px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 font-ledger text-xs">
              <span>
                <strong>{pages.length}</strong> PAGES FROM <strong>{sources.length}</strong>{' '}
                {sources.length === 1 ? 'FILE' : 'FILES'} ·{' '}
                <span className="text-graphite">{formatBytes(totalSourceBytes)}</span>
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setAllSelected(true)}
                  className="px-2 py-1 border border-ink bg-paper hover:bg-ink hover:text-paper cursor-pointer"
                >
                  SELECT ALL
                </button>
                <button
                  type="button"
                  onClick={() => setAllSelected(false)}
                  className="px-2 py-1 border border-ink bg-paper hover:bg-ink hover:text-paper cursor-pointer"
                >
                  NONE
                </button>
                <button
                  id="organize-rotate-selected"
                  type="button"
                  disabled={selectedPages.length === 0}
                  onClick={rotateSelected}
                  className="px-2 py-1 border border-ink bg-paper hover:bg-ink hover:text-paper disabled:opacity-35 cursor-pointer"
                >
                  ROTATE SEL 90°
                </button>
                <button
                  id="organize-reverse-order"
                  type="button"
                  disabled={pages.length < 2}
                  onClick={reverseOrder}
                  className="px-2 py-1 border border-ink bg-paper hover:bg-ink hover:text-paper disabled:opacity-35 cursor-pointer"
                >
                  REVERSE
                </button>
                <button
                  id="organize-delete-selected"
                  type="button"
                  disabled={selectedPages.length === 0}
                  onClick={deleteSelected}
                  className="px-2 py-1 border border-ink bg-paper hover:border-stamp hover:text-stamp disabled:opacity-35 cursor-pointer"
                >
                  DEL SEL
                </button>
              </div>
            </div>

            <div
              id="organize-page-grid"
              className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3"
            >
              {pages.map((page, idx) => (
                <div
                  key={page.id}
                  draggable
                  onDragStart={() => setDragIdx(idx)}
                  onDragEnd={() => setDragIdx(null)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragIdx !== null && dragIdx !== idx) movePage(dragIdx, idx);
                    setDragIdx(null);
                  }}
                  className={[
                    'border p-2.5 flex flex-col gap-2 bg-paper transition-colors',
                    page.selected ? 'border-ink' : 'border-rule opacity-60',
                    dragIdx === idx ? 'bg-surface border-dashed' : ''
                  ].join(' ')}
                >
                  <div className="flex items-center justify-between gap-1 font-ledger text-[11px]">
                    <label className="flex items-center gap-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={page.selected}
                        onChange={() => toggleSelect(idx)}
                        className="accent-ink w-3.5 h-3.5"
                      />
                      <span className="font-semibold text-ink">#{idx + 1}</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => openPageZoom(page, idx)}
                      title="Inspect full-size sheet"
                      className="text-[10px] uppercase px-1.5 py-0.5 border border-rule bg-surface text-ink hover:border-ink cursor-pointer"
                    >
                      ZOOM
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleSelect(idx)}
                    className="aspect-[1/1.3] border border-rule bg-surface p-1.5 flex items-center justify-center overflow-hidden cursor-pointer"
                    aria-label={`Toggle select page ${idx + 1}`}
                  >
                    <img
                      src={page.thumbUrl}
                      alt={`Page ${idx + 1} from ${page.sourceName}`}
                      className="max-w-full max-h-full object-contain border border-rule bg-white"
                      style={{ transform: `rotate(${page.rotationDelta}deg)` }}
                    />
                  </button>

                  <div className="grid grid-cols-4 gap-1 font-ledger text-[11px]">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => movePage(idx, idx - 1)}
                      title="Move left"
                      aria-label={`Move page ${idx + 1} left`}
                      className="py-1 border border-ink bg-paper hover:bg-ink hover:text-paper disabled:opacity-35 cursor-pointer"
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      disabled={idx === pages.length - 1}
                      onClick={() => movePage(idx, idx + 1)}
                      title="Move right"
                      aria-label={`Move page ${idx + 1} right`}
                      className="py-1 border border-ink bg-paper hover:bg-ink hover:text-paper disabled:opacity-35 cursor-pointer"
                    >
                      →
                    </button>
                    <button
                      type="button"
                      onClick={() => rotatePage(idx)}
                      title="Rotate 90° clockwise"
                      aria-label={`Rotate page ${idx + 1} 90 degrees`}
                      className="py-1 border border-ink bg-paper hover:bg-ink hover:text-paper cursor-pointer"
                    >
                      90°
                    </button>
                    <button
                      type="button"
                      onClick={() => deletePage(idx)}
                      title="Remove page"
                      aria-label={`Delete page ${idx + 1}`}
                      className="py-1 border border-ink bg-paper hover:border-stamp hover:text-stamp cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Export Control Column */}
          <aside className="border border-ink bg-surface p-4 space-y-4">
            <h3 className="font-ledger text-xs font-semibold uppercase tracking-widest border-b border-ink pb-2">
              EXPORT OPERATIONS
            </h3>

            <div className="space-y-2">
              <p className="font-ledger text-[11px] uppercase tracking-wider text-graphite">
                1. MERGE SELECTED ({selectedPages.length} / {pages.length})
              </p>
              <button
                id="organize-merge-btn"
                type="button"
                disabled={selectedPages.length === 0 || progress.active}
                onClick={exportMergedSelected}
                className="w-full font-ledger text-xs uppercase tracking-wider px-3 py-2.5 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink disabled:opacity-40 cursor-pointer"
              >
                MERGE SELECTED INTO SINGLE PDF
              </button>
            </div>

            <div className="border-t border-rule pt-4 space-y-2">
              <label
                htmlFor="organize-range-input"
                className="block font-ledger text-[11px] uppercase tracking-wider text-graphite"
              >
                2. EXTRACT PAGE RANGE (1–{pages.length})
              </label>
              <input
                id="organize-range-input"
                type="text"
                value={rangeInput}
                onChange={(e) => {
                  setRangeInput(e.target.value);
                  if (rangeError) setRangeError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') exportPageRange();
                }}
                placeholder={`e.g. 1-3, 5${pages.length >= 8 ? ', 8-10' : ''}`}
                className="w-full px-3 py-2 border border-ink bg-paper font-ledger text-xs text-ink"
              />
              {rangeError && <p className="font-ledger text-[11px] text-stamp">{rangeError}</p>}
              <button
                id="organize-extract-range-btn"
                type="button"
                disabled={progress.active}
                onClick={exportPageRange}
                className="w-full font-ledger text-xs uppercase tracking-wider px-3 py-2 border border-ink bg-paper text-ink hover:bg-ink hover:text-paper disabled:opacity-40 cursor-pointer"
              >
                EXTRACT PAGE RANGE
              </button>
            </div>

            <div className="border-t border-rule pt-4 space-y-2">
              <p className="font-ledger text-[11px] uppercase tracking-wider text-graphite">
                3. BURST ALL PAGES
              </p>
              <button
                id="organize-split-zip-btn"
                type="button"
                disabled={pages.length === 0 || progress.active}
                onClick={exportSplitEveryPageZip}
                className="w-full font-ledger text-xs uppercase tracking-wider px-3 py-2 border border-ink bg-paper text-ink hover:bg-ink hover:text-paper disabled:opacity-40 cursor-pointer"
              >
                SPLIT EVERY PAGE (.ZIP)
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* High-Res Page Zoom Lightbox (Strict Editorial E-Ink: 0px radius, zero shadow/blur) */}
      {zoom && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={zoom.title}
          onClick={closeZoom}
          className="fixed inset-0 z-50 bg-ink/70 p-4 sm:p-8 flex items-center justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl max-h-[90vh] flex flex-col border border-ink bg-paper"
          >
            <div className="bg-surface border-b border-ink px-4 py-2.5 flex items-center justify-between gap-3">
              <span className="font-ledger text-xs uppercase tracking-wider text-ink truncate">
                {zoom.title}
              </span>
              <button
                id="zoom-close-btn"
                type="button"
                onClick={closeZoom}
                className="font-ledger text-xs uppercase px-2.5 py-1 border border-ink bg-paper text-ink hover:bg-ink hover:text-paper cursor-pointer"
              >
                CLOSE [ESC]
              </button>
            </div>
            <div className="flex-1 overflow-auto p-4 bg-surface flex items-center justify-center">
              {zoom.loading || !zoom.url ? (
                <p className="font-ledger text-xs text-graphite py-12">RENDERING HIGH-RES SHEET...</p>
              ) : (
                <img
                  src={zoom.url}
                  alt={zoom.title}
                  className="max-w-full max-h-[74vh] object-contain border border-ink bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}

      <ReceiptLedger
        items={receipts}
        zipFilename="paperbench-organized.zip"
        currentTool="pdf-organize"
        onRename={renameReceipt}
        onSendToTool={onSendToTool}
        onClear={() => setReceipts([])}
      />
    </div>
  );
}
