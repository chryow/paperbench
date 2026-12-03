import { useCallback, useEffect, useRef, useState } from 'react';
import { DropZone } from '../DropZone.tsx';
import { ProgressLedger } from '../ProgressLedger.tsx';
import { ReceiptLedger } from '../ReceiptLedger.tsx';
import type { ProgressState, ReceiptItem, ToolProps } from '../../types.ts';
import { formatBytes, isAbortError, stripExtension } from '../../lib/format.ts';
import {
  EncryptedPdfError,
  compressPdfLossless,
  compressPdfRasterize,
  compressPdfToTargetSize,
  loadUnencryptedPdf,
  openPdfRenderer,
  readFileAsBytes
} from '../../lib/pdfEngine.ts';
import { createSpecimenPdf } from '../../lib/samples.ts';

type CompressionMode = 'lossless' | 'rasterize' | 'target-size';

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

const TARGET_MB_PRESETS = [0.5, 1, 2, 5, 10];

export function PdfCompressTool({ handoff, onConsumeHandoff, onSendToTool }: ToolProps) {
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(null);
  const [pageCount, setPageCount] = useState<number>(0);

  // User-supplied password unlock for owned encrypted PDFs
  const [needsPassword, setNeedsPassword] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [unlockedPassword, setUnlockedPassword] = useState<string | undefined>(undefined);

  const [mode, setMode] = useState<CompressionMode>('lossless');
  const [dpi, setDpi] = useState<number>(150);
  const [quality, setQuality] = useState<number>(0.72);
  const [grayscale, setGrayscale] = useState<boolean>(false);
  const [targetMb, setTargetMb] = useState<string>('2');

  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressState>({
    active: false,
    label: '',
    current: 0,
    total: 0
  });
  const [receipts, setReceipts] = useState<ReceiptItem[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const handleFiles = useCallback(async (files: File[]) => {
    const file = files.find(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (!file) {
      setNotice('UNSUPPORTED FILE: Select a .PDF document to compress.');
      return;
    }

    setNotice(null);
    setNeedsPassword(false);
    setPasswordInput('');
    setUnlockedPassword(undefined);

    try {
      const bytes = await readFileAsBytes(file);
      try {
        const doc = await loadUnencryptedPdf(bytes, file.name);
        setSourceFile(file);
        setSourceBytes(bytes);
        setPageCount(doc.getPageCount());
      } catch (err) {
        if (err instanceof EncryptedPdfError) {
          setSourceFile(file);
          setSourceBytes(bytes);
          setPageCount(0);
          setNeedsPassword(true);
          setMode('rasterize');
          setNotice(
            `ENCRYPTED PDF DETECTED: "${file.name}" requires a password. Enter your document password below to unlock and raster-compress locally in RAM.`
          );
        } else {
          throw err;
        }
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to load PDF.');
      setSourceFile(null);
      setSourceBytes(null);
      setPageCount(0);
    }
  }, []);

  useEffect(() => {
    if (!handoff) return;
    const f = handoff.file;
    queueMicrotask(() => {
      onConsumeHandoff?.();
      void handleFiles([f]);
    });
  }, [handoff, onConsumeHandoff, handleFiles]);

  const handleUnlockEncrypted = async () => {
    if (!sourceFile || !sourceBytes || !passwordInput) return;
    setNotice(null);
    try {
      const handle = await openPdfRenderer(sourceBytes, sourceFile.name, passwordInput);
      const count = handle.numPages;
      await handle.destroy();
      setPageCount(count);
      setUnlockedPassword(passwordInput);
      setNeedsPassword(false);
      setNotice('UNLOCKED LOCALLY IN RAM: Lossless repack is unavailable for encrypted PDFs — use Rasterize or Target Size mode.');
    } catch {
      setNotice('INCORRECT PASSWORD: Could not unlock PDF locally.');
    }
  };

  const handleSpecimen = async () => {
    const sample = await createSpecimenPdf('dossier');
    await handleFiles([sample]);
  };

  const runCompression = async () => {
    if (!sourceFile || !sourceBytes || progress.active || needsPassword) return;
    setNotice(null);

    const controller = new AbortController();
    abortRef.current = controller;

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
            }),
          controller.signal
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
      } else if (mode === 'rasterize') {
        const result = await compressPdfRasterize(
          sourceBytes,
          { dpi, quality, grayscale, password: unlockedPassword },
          sourceFile.name,
          (current, total) =>
            setProgress({
              active: true,
              label: `RASTERIZING · PAGE ${current} / ${total}`,
              current,
              total
            }),
          controller.signal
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
      } else {
        const mb = Number.parseFloat(targetMb);
        if (!Number.isFinite(mb) || mb <= 0) {
          setNotice('INVALID TARGET SIZE: Enter a positive target size in MB (e.g. 2).');
          return;
        }
        const targetBytes = Math.round(mb * 1024 * 1024);
        const result = await compressPdfToTargetSize(
          sourceBytes,
          { targetBytes, grayscale, password: unlockedPassword },
          sourceFile.name,
          (current, total, status) =>
            setProgress({
              active: true,
              label: status || `TARGET FIT · PAGE ${current} / ${total}`,
              current,
              total
            }),
          controller.signal
        );
        const blob = new Blob([new Uint8Array(result.bytes)], { type: 'application/pdf' });
        const badge =
          result.usedMode === 'lossless'
            ? `TARGET ≤ ${mb} MB · LOSSLESS FIT`
            : `TARGET ${result.metTarget ? 'MET' : 'BEST'} · ${result.chosenDpi} DPI · Q${Math.round((result.chosenQuality ?? 0.5) * 100)}`;

        setReceipts((prev) => [
          {
            id: crypto.randomUUID(),
            filename: `${base}-under-${mb}mb.pdf`,
            beforeBytes: sourceFile.size,
            afterBytes: blob.size,
            badge,
            blob
          },
          ...prev
        ]);
      }
    } catch (err) {
      if (isAbortError(err)) setNotice('OPERATION CANCELLED: Compression aborted.');
      else setNotice(err instanceof Error ? err.message : 'Compression failed.');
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
      <div className="border-b border-rule pb-3">
        <h2 className="font-serif font-bold text-2xl text-ink">PDF Compress</h2>
        <p className="text-sm text-graphite mt-0.5">
          Choose lossless object-stream repacking, manual DPI/grayscale rasterization, or automatic target-size fitting.
        </p>
      </div>

      {notice && (
        <div role="alert" className="border border-stamp bg-surface px-4 py-3 font-ledger text-xs text-ink">
          <span className="text-stamp mr-2">●</span>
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
                {pageCount > 0 ? `${pageCount} ${pageCount === 1 ? 'PAGE' : 'PAGES'} · ` : ''}
                ORIGINAL SIZE: <strong className="text-ink">{formatBytes(sourceFile.size)}</strong>
                {unlockedPassword ? ' · UNLOCKED IN RAM' : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                abortRef.current?.abort();
                setSourceFile(null);
                setSourceBytes(null);
                setPageCount(0);
                setNeedsPassword(false);
                setPasswordInput('');
                setUnlockedPassword(undefined);
                setNotice(null);
              }}
              className="font-ledger text-xs uppercase tracking-wider px-3 py-1.5 border border-ink bg-paper text-ink hover:border-stamp hover:text-stamp cursor-pointer"
            >
              SWITCH PDF
            </button>
          </div>

          {/* Local Password Unlock Prompt (only if encrypted) */}
          {needsPassword && (
            <div className="border border-ink bg-surface p-4 space-y-3">
              <label
                htmlFor="compress-pdf-password"
                className="block font-ledger text-xs uppercase tracking-wider text-ink"
              >
                ENTER PDF PASSWORD (LOCAL RAM ONLY — NEVER TRANSMITTED)
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id="compress-pdf-password"
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleUnlockEncrypted();
                  }}
                  placeholder="Document password"
                  className="flex-1 min-w-[200px] px-3 py-2 border border-ink bg-paper font-ledger text-xs text-ink"
                />
                <button
                  type="button"
                  onClick={handleUnlockEncrypted}
                  className="font-ledger text-xs uppercase tracking-wider px-4 py-2 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink cursor-pointer"
                >
                  UNLOCK LOCALLY
                </button>
              </div>
            </div>
          )}

          {!needsPassword && (
            <>
              {/* Three Explicit Compression Modes */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <button
                  id="compress-mode-lossless"
                  type="button"
                  disabled={Boolean(unlockedPassword)}
                  onClick={() => setMode('lossless')}
                  aria-pressed={mode === 'lossless'}
                  className={[
                    'text-left p-4 border cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed',
                    mode === 'lossless'
                      ? 'border-ink bg-ink text-paper'
                      : 'border-ink bg-paper text-ink hover:bg-surface'
                  ].join(' ')}
                >
                  <div className="flex items-center justify-between gap-2 font-ledger text-xs uppercase tracking-wider">
                    <span>1. KEEP TEXT (LOSSLESS)</span>
                    {mode === 'lossless' && <span className="text-stamp">●</span>}
                  </div>
                  <p className={['mt-2 text-xs leading-relaxed', mode === 'lossless' ? 'text-rule' : 'text-graphite'].join(' ')}>
                    Re-saves via pdf-lib object streams &amp; strips metadata. Text remains 100% sharp and selectable.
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
                    <span>2. SMALLEST (RASTERIZE)</span>
                    {mode === 'rasterize' && <span className="text-stamp">●</span>}
                  </div>
                  <p className={['mt-2 text-xs leading-relaxed', mode === 'rasterize' ? 'text-rule' : 'text-graphite'].join(' ')}>
                    Manual DPI &amp; JPEG quality presets with optional B&amp;W Grayscale for heavy scans and forms.
                  </p>
                </button>

                <button
                  id="compress-mode-target"
                  type="button"
                  onClick={() => setMode('target-size')}
                  aria-pressed={mode === 'target-size'}
                  className={[
                    'text-left p-4 border cursor-pointer transition-colors',
                    mode === 'target-size'
                      ? 'border-ink bg-ink text-paper'
                      : 'border-ink bg-paper text-ink hover:bg-surface'
                  ].join(' ')}
                >
                  <div className="flex items-center justify-between gap-2 font-ledger text-xs uppercase tracking-wider">
                    <span>3. TARGET SIZE (AUTO-FIT)</span>
                    {mode === 'target-size' && <span className="text-stamp">●</span>}
                  </div>
                  <p className={['mt-2 text-xs leading-relaxed', mode === 'target-size' ? 'text-rule' : 'text-graphite'].join(' ')}>
                    Samples pages and binary-searches DPI &amp; quality to fit under a strict portal upload limit (MB).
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
                              active ? 'bg-ink text-paper' : 'bg-paper text-ink hover:bg-surface'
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

              {/* Target Size Controls */}
              {mode === 'target-size' && (
                <div className="border border-ink bg-surface p-4 space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
                    <div className="space-y-2">
                      <label
                        htmlFor="compress-target-mb"
                        className="block font-ledger text-[11px] uppercase tracking-wider text-graphite"
                      >
                        MAX FILE SIZE CAP (MB)
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {TARGET_MB_PRESETS.map((val) => (
                          <button
                            key={val}
                            type="button"
                            onClick={() => setTargetMb(String(val))}
                            className={[
                              'font-ledger text-xs px-2.5 py-1.5 border border-ink cursor-pointer',
                              targetMb === String(val) ? 'bg-ink text-paper' : 'bg-paper text-ink'
                            ].join(' ')}
                          >
                            {val} MB
                          </button>
                        ))}
                        <input
                          id="compress-target-mb"
                          type="number"
                          min="0.1"
                          step="0.1"
                          value={targetMb}
                          onChange={(e) => setTargetMb(e.target.value)}
                          className="w-24 px-2.5 py-1.5 border border-ink bg-paper font-ledger text-xs text-ink"
                        />
                      </div>
                    </div>

                    <label className="flex items-start gap-2.5 border border-ink bg-paper p-3 cursor-pointer select-none">
                      <input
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
                          Helps preserve sharper DPI when fitting large documents under strict MB limits.
                        </span>
                      </div>
                    </label>
                  </div>
                </div>
              )}

              <ProgressLedger progress={progress} onAbort={() => abortRef.current?.abort()} />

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
                    : mode === 'rasterize'
                      ? `RASTERIZE & COMPRESS (${dpi} DPI)`
                      : `AUTO-FIT UNDER ${targetMb || '?'} MB`}
              </button>
            </>
          )}
        </div>
      )}

      <ReceiptLedger
        items={receipts}
        zipFilename="paperbench-compressed.zip"
        currentTool="pdf-compress"
        onRename={renameReceipt}
        onSendToTool={onSendToTool}
        onClear={() => setReceipts([])}
      />
    </div>
  );
}
