import { useCallback, useState } from 'react';
import { DropZone } from '../DropZone.tsx';
import { ProgressLedger } from '../ProgressLedger.tsx';
import { ReceiptLedger } from '../ReceiptLedger.tsx';
import type { ProgressState, ReceiptItem } from '../../types.ts';
import { formatBytes, stripExtension } from '../../lib/format.ts';
import {
  EncryptedPdfError,
  compressPdfLossless,
  compressPdfRasterize,
  loadUnencryptedPdf,
  readFileAsBytes
} from '../../lib/pdfEngine.ts';
import { createSpecimenPdf } from '../../lib/samples.ts';

type CompressionMode = 'lossless' | 'rasterize';

interface DpiPreset {
  label: string;
  dpi: number;
  defaultQuality: number;
}

const DPI_PRESETS: DpiPreset[] = [
  { label: 'Balanced 150 DPI', dpi: 150, defaultQuality: 0.72 },
  { label: 'Portal Upload 110 DPI', dpi: 110, defaultQuality: 0.62 },
  { label: 'Ultra Compact 85 DPI', dpi: 85, defaultQuality: 0.5 }
];

export function PdfCompressTool() {
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(null);
  const [pageCount, setPageCount] = useState<number>(0);

  const [mode, setMode] = useState<CompressionMode>('lossless');
  const [dpi, setDpi] = useState<number>(150);
  const [quality, setQuality] = useState<number>(0.72);
  const [grayscale, setGrayscale] = useState<boolean>(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressState>({
    active: false,
    label: '',
    current: 0,
    total: 0
  });
  const [receipts, setReceipts] = useState<ReceiptItem[]>([]);

  const handleFiles = useCallback(async (files: File[]) => {
    const file = files.find(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (!file) {
      setNotice('UNSUPPORTED FILE: Select a .PDF document to compress.');
      return;
    }

    setNotice(null);
    try {
      const bytes = await readFileAsBytes(file);
      const doc = await loadUnencryptedPdf(bytes, file.name);
      setSourceFile(file);
      setSourceBytes(bytes);
      setPageCount(doc.getPageCount());
    } catch (err) {
      if (err instanceof EncryptedPdfError) {
        setNotice(`ENCRYPTED PDF DETECTED: ${err.message}`);
      } else {
        setNotice(err instanceof Error ? err.message : 'Unable to load PDF.');
      }
      setSourceFile(null);
      setSourceBytes(null);
      setPageCount(0);
    }
  }, []);

  const handleSpecimen = async () => {
    const sample = await createSpecimenPdf('dossier');
    await handleFiles([sample]);
  };

  const runCompression = async () => {
    if (!sourceFile || !sourceBytes || progress.active) return;
    setNotice(null);

    try {
      const base = stripExtension(sourceFile.name);
      if (mode === 'lossless') {
        const result = await compressPdfLossless(
          sourceBytes,
          sourceFile.name,
          (current, total) =>
            setProgress({
              active: true,
              label: `REPACKING STRUCTURE · PAGE ${current} / ${total}`,
              current,
              total
            })
        );
        const blob = new Blob([new Uint8Array(result.bytes)], { type: 'application/pdf' });
        setReceipts((prev) => [
          {
            id: crypto.randomUUID(),
            filename: `${base}-repacked.pdf`,
            beforeBytes: sourceFile.size,
            afterBytes: blob.size,
            badge: 'LOSSLESS · TEXT PRESERVED',
            blob
          },
          ...prev
        ]);
      } else {
        const result = await compressPdfRasterize(
          sourceBytes,
          { dpi, quality, grayscale },
          sourceFile.name,
          (current, total) =>
            setProgress({
              active: true,
              label: `RASTERIZING · PAGE ${current} / ${total}`,
              current,
              total
            })
        );
        const blob = new Blob([new Uint8Array(result.bytes)], { type: 'application/pdf' });
        setReceipts((prev) => [
          {
            id: crypto.randomUUID(),
            filename: `${base}-${dpi}dpi${grayscale ? '-bw' : ''}.pdf`,
            beforeBytes: sourceFile.size,
            afterBytes: blob.size,
            badge: `${dpi} DPI · Q${Math.round(quality * 100)}${grayscale ? ' · GRAYSCALE' : ''}`,
            blob
          },
          ...prev
        ]);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Compression failed.');
    } finally {
      setProgress({ active: false, label: '', current: 0, total: 0 });
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-rule pb-3">
        <h2 className="font-serif font-bold text-2xl text-ink">PDF Compress</h2>
        <p className="text-sm text-graphite mt-0.5">
          Choose between lossless object-stream repacking (selectable text intact) or full page rasterization with DPI &amp; B&amp;W controls.
        </p>
      </div>

      {notice && (
        <div role="alert" className="border border-stamp bg-surface px-4 py-3 font-ledger text-xs text-ink">
          <span className="inline-block w-2 h-2 bg-stamp mr-2 align-middle" />
          {notice}
        </div>
      )}

      {!sourceFile ? (
        <DropZone
          id="compress-dropzone"
          accept=".pdf,application/pdf"
          multiple={false}
          title="Drop a PDF file to compress locally"
          subtitle="SEQUENTIAL PAGE PROCESSING · SAFE FOR 50+ PAGE DOCUMENTS"
          specimenLabel="LOAD SPECIMEN PDF"
          onSpecimen={handleSpecimen}
          onFiles={handleFiles}
        />
      ) : (
        <div className="space-y-5">
          {/* Active File Ledger Row */}
          <div className="border border-ink bg-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="font-ledger text-xs space-y-0.5">
              <p className="font-semibold text-ink">{sourceFile.name}</p>
              <p className="text-graphite">
                {pageCount} {pageCount === 1 ? 'PAGE' : 'PAGES'} · ORIGINAL SIZE:{' '}
                <strong className="text-ink">{formatBytes(sourceFile.size)}</strong>
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setSourceFile(null);
                setSourceBytes(null);
                setPageCount(0);
              }}
              className="font-ledger text-xs uppercase tracking-wider px-3 py-1.5 border border-ink bg-paper text-ink hover:border-stamp hover:text-stamp cursor-pointer"
            >
              SWITCH PDF
            </button>
          </div>

          {/* Two Explicit Compression Modes */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <button
              id="compress-mode-lossless"
              type="button"
              onClick={() => setMode('lossless')}
              aria-pressed={mode === 'lossless'}
              className={[
                'text-left p-4 border cursor-pointer transition-colors',
                mode === 'lossless'
                  ? 'border-ink bg-ink text-paper'
                  : 'border-ink bg-paper text-ink hover:bg-surface'
              ].join(' ')}
            >
              <div className="flex items-center justify-between gap-2 font-ledger text-xs uppercase tracking-wider">
                <span>1. KEEP TEXT (LOSSLESS STRUCTURE REPACK)</span>
                {mode === 'lossless' && <span className="inline-block w-2 h-2 bg-stamp" />}
              </div>
              <p
                className={[
                  'mt-2 text-xs leading-relaxed',
                  mode === 'lossless' ? 'text-rule' : 'text-graphite'
                ].join(' ')}
              >
                Re-saves via pdf-lib with object stream compression and stripped metadata. Keeps vector graphics and text 100% sharp and selectable.
              </p>
            </button>

            <button
              id="compress-mode-rasterize"
              type="button"
              onClick={() => setMode('rasterize')}
              aria-pressed={mode === 'rasterize'}
              className={[
                'text-left p-4 border cursor-pointer transition-colors',
                mode === 'rasterize'
                  ? 'border-ink bg-ink text-paper'
                  : 'border-ink bg-paper text-ink hover:bg-surface'
              ].join(' ')}
            >
              <div className="flex items-center justify-between gap-2 font-ledger text-xs uppercase tracking-wider">
                <span>2. SMALLEST FILE (RASTERIZE PAGES)</span>
                {mode === 'rasterize' && <span className="inline-block w-2 h-2 bg-stamp" />}
              </div>
              <p
                className={[
                  'mt-2 text-xs leading-relaxed',
                  mode === 'rasterize' ? 'text-rule' : 'text-graphite'
                ].join(' ')}
              >
                Renders each page to canvas and re-encodes as compressed JPEG sheets. Tradeoff: text becomes raster image pixels for maximum size reduction on scans.
              </p>
            </button>
          </div>

          {/* Rasterize Controls */}
          {mode === 'rasterize' && (
            <div className="border border-ink bg-surface p-4 space-y-4">
              <div className="space-y-2">
                <span className="block font-ledger text-[11px] uppercase tracking-wider text-graphite">
                  QUICK TARGET PRESETS
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {DPI_PRESETS.map((preset) => {
                    const active = dpi === preset.dpi;
                    return (
                      <button
                        key={preset.dpi}
                        type="button"
                        onClick={() => {
                          setDpi(preset.dpi);
                          setQuality(preset.defaultQuality);
                        }}
                        className={[
                          'font-ledger text-xs px-3 py-2 border border-ink cursor-pointer',
                          active
                            ? 'bg-ink text-paper'
                            : 'bg-paper text-ink hover:bg-surface'
                        ].join(' ')}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center border-t border-rule pt-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between font-ledger text-xs">
                    <label htmlFor="compress-quality-slider" className="uppercase tracking-wider text-graphite">
                      JPEG QUALITY
                    </label>
                    <span className="text-ink font-semibold">{quality.toFixed(2)}</span>
                  </div>
                  <input
                    id="compress-quality-slider"
                    type="range"
                    min="0.35"
                    max="0.90"
                    step="0.01"
                    value={quality}
                    onChange={(e) => setQuality(Number.parseFloat(e.target.value))}
                  />
                  <div className="flex justify-between font-ledger text-[10px] text-graphite">
                    <span>0.35 (SMALLEST)</span>
                    <span>0.90 (HIGH)</span>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 border border-ink bg-paper p-3 cursor-pointer select-none">
                  <input
                    id="compress-grayscale-toggle"
                    type="checkbox"
                    checked={grayscale}
                    onChange={(e) => setGrayscale(e.target.checked)}
                    className="accent-ink mt-0.5 w-4 h-4"
                  />
                  <div>
                    <span className="block font-ledger text-xs font-semibold uppercase tracking-wider text-ink">
                      GRAYSCALE (B&amp;W DOCUMENT)
                    </span>
                    <span className="block text-xs text-graphite mt-0.5">
                      Strips color channels for heavy size savings on forms, invoices, and scanned reports.
                    </span>
                  </div>
                </label>
              </div>
            </div>
          )}

          <ProgressLedger progress={progress} />

          <button
            id="compress-run-btn"
            type="button"
            disabled={progress.active}
            onClick={runCompression}
            className="w-full sm:w-auto font-ledger text-xs uppercase tracking-widest px-6 py-3 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink disabled:opacity-40 cursor-pointer"
          >
            {progress.active
              ? 'COMPRESSING IN BROWSER RAM...'
              : mode === 'lossless'
                ? 'RUN LOSSLESS STRUCTURE REPACK'
                : `RASTERIZE & COMPRESS (${dpi} DPI)`}
          </button>
        </div>
      )}

      <ReceiptLedger
        items={receipts}
        zipFilename="paperbench-compressed.zip"
        onClear={() => setReceipts([])}
      />
    </div>
  );
}
