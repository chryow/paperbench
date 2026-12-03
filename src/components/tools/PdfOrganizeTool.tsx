import { useCallback, useEffect, useRef, useState } from 'react';
import { DropZone } from '../DropZone.tsx';
import { ProgressLedger } from '../ProgressLedger.tsx';
import { ReceiptLedger } from '../ReceiptLedger.tsx';
import type { ProgressState, ReceiptItem } from '../../types.ts';
import { formatBytes, parsePageRange, stripExtension, yieldToMain } from '../../lib/format.ts';
import { buildZipBlob } from '../../lib/download.ts';
import {
  EncryptedPdfError,
  buildPdfFromPagePlan,
  loadUnencryptedPdf,
  openPdfRenderer,
  readFileAsBytes,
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

export function PdfOrganizeTool() {
  const [sources, setSources] = useState<PdfSourceRecord[]>([]);
  const [pages, setPages] = useState<OrganizedPage[]>([]);
  const [rangeInput, setRangeInput] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [progress, setProgress] = useState<ProgressState>({
    active: false,
    label: '',
    current: 0,
    total: 0
  });
  const [receipts, setReceipts] = useState<ReceiptItem[]>([]);

  const thumbUrlsRef = useRef<Set<string>>(new Set());

  const revokeAllThumbs = useCallback(() => {
    for (const url of thumbUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    thumbUrlsRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      revokeAllThumbs();
    };
  }, [revokeAllThumbs]);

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

    for (const file of pdfFiles) {
      try {
        setProgress({
          active: true,
          label: `LOADING ${file.name.toUpperCase()}`,
          current: 0,
          total: 0
        });
        const bytes = await readFileAsBytes(file);
        // Verify unencrypted before rendering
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
        if (err instanceof EncryptedPdfError) {
          setNotice(`ENCRYPTED PDF DETECTED: ${err.message}`);
        } else {
          const msg = err instanceof Error ? err.message : 'Unknown PDF error.';
          setNotice(`FAILED TO OPEN "${file.name}": ${msg}`);
        }
      }
    }

    setProgress({ active: false, label: '', current: 0, total: 0 });
  }, []);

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

  const resetWorkspace = () => {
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
          })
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
      setNotice(err instanceof Error ? err.message : 'Failed to build merged PDF.');
    } finally {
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
          })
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
      setNotice(err instanceof Error ? err.message : 'Failed to extract range.');
    } finally {
      setProgress({ active: false, label: '', current: 0, total: 0 });
    }
  };

  const exportSplitEveryPageZip = async () => {
    if (pages.length === 0) return;
    setNotice(null);
    setRangeError(null);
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
          })
      );
      setProgress({ active: true, label: 'PACKING .ZIP ARCHIVE', current: 1, total: 1 });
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
      setNotice(err instanceof Error ? err.message : 'Failed to split PDF pages.');
    } finally {
      setProgress({ active: false, label: '', current: 0, total: 0 });
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-rule pb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif font-bold text-2xl text-ink">PDF Organize</h2>
          <p className="text-sm text-graphite mt-0.5">
            Merge multiple PDFs, drag or nudge pages into order, rotate 90°, extract ranges, or burst every page into a ZIP.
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
            <span className="inline-block w-2 h-2 bg-stamp mr-2 align-middle" />
            {notice}
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="underline cursor-pointer shrink-0"
          >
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

      <ProgressLedger progress={progress} />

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
              <div className="flex items-center gap-2">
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
                    <span
                      className="text-graphite truncate max-w-[110px]"
                      title={`${page.sourceName} (p.${page.pageIndex + 1})`}
                    >
                      p.{page.pageIndex + 1}
                    </span>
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

            {/* Mode 1: Merge Selected */}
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

            {/* Mode 2: Extract Page Range */}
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
              {rangeError && (
                <p className="font-ledger text-[11px] text-stamp">{rangeError}</p>
              )}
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

            {/* Mode 3: Split Every Page (.zip) */}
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

      <ReceiptLedger
        items={receipts}
        zipFilename="paperbench-organized.zip"
        onClear={() => setReceipts([])}
      />
    </div>
  );
}
