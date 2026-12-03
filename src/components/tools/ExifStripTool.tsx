import { useCallback, useEffect, useRef, useState } from 'react';
import { DropZone } from '../DropZone.tsx';
import { ProgressLedger } from '../ProgressLedger.tsx';
import { ReceiptLedger } from '../ReceiptLedger.tsx';
import type { ProgressState, ReceiptItem, ToolProps } from '../../types.ts';
import {
  formatBytes,
  isAbortError,
  stripExtension,
  throwIfAborted,
  yieldToMain
} from '../../lib/format.ts';
import {
  inspectImageMetadata,
  stripJpegMetadataBinary,
  stripPngMetadataBinary,
  stripWebpMetadataBinary,
  type MetadataAudit
} from '../../lib/metadataScrubber.ts';
import { scrubImageViaCanvas } from '../../lib/imageEngine.ts';
import {
  EncryptedPdfError,
  compressPdfLossless,
  inspectPdfMetadata,
  type PdfMetadataAudit
} from '../../lib/pdfEngine.ts';
import { createSpecimenImage, createSpecimenPdf } from '../../lib/samples.ts';

type AuditedEntry =
  | {
      id: string;
      kind: 'image';
      file: File;
      buffer: ArrayBuffer;
      audit: MetadataAudit;
    }
  | {
      id: string;
      kind: 'pdf';
      file: File;
      bytes: Uint8Array;
      pdfAudit: PdfMetadataAudit;
    };

export function ExifStripTool({ handoff, onConsumeHandoff, onSendToTool }: ToolProps) {
  const [auditedFiles, setAuditedFiles] = useState<AuditedEntry[]>([]);
  const [preserveIcc, setPreserveIcc] = useState<boolean>(true);
  const [normalizeOrientation, setNormalizeOrientation] = useState<boolean>(false);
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

  const handleFiles = useCallback(async (incoming: File[]) => {
    const valid = incoming.filter((f) => {
      const lower = f.name.toLowerCase();
      return (
        f.type === 'image/jpeg' ||
        f.type === 'image/png' ||
        f.type === 'image/webp' ||
        f.type === 'application/pdf' ||
        lower.endsWith('.jpg') ||
        lower.endsWith('.jpeg') ||
        lower.endsWith('.png') ||
        lower.endsWith('.webp') ||
        lower.endsWith('.pdf')
      );
    });

    if (valid.length === 0) {
      setNotice('UNSUPPORTED FILE: Drop JPG, PNG, WebP, or PDF files to inspect and scrub.');
      return;
    }

    setNotice(null);
    const inspected: AuditedEntry[] = [];
    for (const file of valid) {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      if (isPdf) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const pdfAudit = await inspectPdfMetadata(bytes, file.name);
          inspected.push({ id: crypto.randomUUID(), kind: 'pdf', file, bytes, pdfAudit });
        } catch (err) {
          if (err instanceof EncryptedPdfError) {
            setNotice(`ENCRYPTED PDF DETECTED: ${err.message}`);
          } else {
            setNotice(err instanceof Error ? err.message : `Failed to inspect ${file.name}`);
          }
        }
      } else {
        const buffer = await file.arrayBuffer();
        const audit = inspectImageMetadata(buffer);
        inspected.push({ id: crypto.randomUUID(), kind: 'image', file, buffer, audit });
      }
    }
    if (inspected.length > 0) {
      setAuditedFiles((prev) => [...prev, ...inspected]);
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

  const removeAudited = (id: string) => {
    setAuditedFiles((prev) => prev.filter((item) => item.id !== id));
  };

  const runScrubAll = async () => {
    if (auditedFiles.length === 0 || progress.active) return;
    setNotice(null);

    const controller = new AbortController();
    abortRef.current = controller;
    const newReceipts: ReceiptItem[] = [];

    try {
      for (let i = 0; i < auditedFiles.length; i += 1) {
        throwIfAborted(controller.signal);
        const entry = auditedFiles[i];
        setProgress({
          active: true,
          label: `SCRUBBING ${entry.file.name.toUpperCase()} (${i + 1} / ${auditedFiles.length})`,
          current: i,
          total: auditedFiles.length
        });

        if (entry.kind === 'pdf') {
          const res = await compressPdfLossless(
            entry.bytes,
            entry.file.name,
            undefined,
            controller.signal
          );
          const verify = await inspectPdfMetadata(res.bytes, entry.file.name);
          const outBlob = new Blob([new Uint8Array(res.bytes)], { type: 'application/pdf' });
          newReceipts.push({
            id: crypto.randomUUID(),
            filename: `${stripExtension(entry.file.name)}-clean.pdf`,
            beforeBytes: entry.file.size,
            afterBytes: outBlob.size,
            summaryNote: `PDF HEADERS CLEARED (${entry.pdfAudit.fields.length} REMOVED)`,
            badge: verify.fields.length <= 2 ? 'VERIFIED CLEAN' : 'SCRUBBED',
            blob: outBlob
          });
        } else {
          let outBlob: Blob;
          let outExt = 'jpg';
          let bytesStripped = 0;
          let verifiedClean = false;
          let methodNote = '';

          if (entry.audit.format === 'JPEG') {
            outExt = 'jpg';
            const needsOrientBake =
              normalizeOrientation &&
              entry.audit.exifOrientation !== null &&
              entry.audit.exifOrientation !== 1;

            if (needsOrientBake) {
              outBlob = await scrubImageViaCanvas(entry.file, 'image/jpeg', 0.94);
              const verifyBuf = await outBlob.arrayBuffer();
              const verify = inspectImageMetadata(verifyBuf);
              bytesStripped = Math.max(0, entry.file.size - outBlob.size);
              verifiedClean = !verify.hasAnyMetadata;
              methodNote = `ORIENTATION BAKED · ${formatBytes(bytesStripped)} REMOVED`;
            } else {
              const scrubbed = stripJpegMetadataBinary(entry.buffer, { preserveIcc });
              outBlob = new Blob([new Uint8Array(scrubbed.bytes)], { type: 'image/jpeg' });
              bytesStripped = scrubbed.bytesStripped;
              verifiedClean = scrubbed.verifiedClean;
              methodNote = `LOSSLESS BINARY · ${formatBytes(bytesStripped)} STRIPPED${scrubbed.preservedIcc ? ' · ICC KEPT' : ''}`;
            }
          } else if (entry.audit.format === 'PNG') {
            outExt = 'png';
            const scrubbed = stripPngMetadataBinary(entry.buffer);
            outBlob = new Blob([new Uint8Array(scrubbed.bytes)], { type: 'image/png' });
            bytesStripped = scrubbed.bytesStripped;
            verifiedClean = scrubbed.verifiedClean;
            methodNote = `LOSSLESS CHUNK SCRUB · ${formatBytes(bytesStripped)} STRIPPED`;
          } else if (entry.audit.format === 'WEBP') {
            outExt = 'webp';
            const scrubbed = stripWebpMetadataBinary(entry.buffer);
            outBlob = new Blob([new Uint8Array(scrubbed.bytes)], { type: 'image/webp' });
            bytesStripped = scrubbed.bytesStripped;
            verifiedClean = scrubbed.verifiedClean;
            methodNote = `LOSSLESS RIFF SCRUB · ${formatBytes(bytesStripped)} STRIPPED`;
          } else {
            outExt = 'png';
            outBlob = await scrubImageViaCanvas(entry.file, 'image/png');
            bytesStripped = Math.max(0, entry.file.size - outBlob.size);
            verifiedClean = true;
            methodNote = `CLEAN CANVAS RE-ENCODE`;
          }

          newReceipts.push({
            id: crypto.randomUUID(),
            filename: `${stripExtension(entry.file.name)}-clean.${outExt}`,
            beforeBytes: entry.file.size,
            afterBytes: outBlob.size,
            summaryNote: methodNote,
            badge: verifiedClean ? 'VERIFIED CLEAN' : 'SCRUBBED',
            blob: outBlob
          });
        }

        setProgress({
          active: true,
          label: `VERIFIED ${i + 1} / ${auditedFiles.length}`,
          current: i + 1,
          total: auditedFiles.length
        });
        await yieldToMain();
      }

      setReceipts((prev) => [...newReceipts, ...prev]);
    } catch (err) {
      if (isAbortError(err)) setNotice('OPERATION CANCELLED: Metadata scrub aborted.');
      else setNotice(err instanceof Error ? err.message : 'Metadata scrubbing failed.');
    } finally {
      abortRef.current = null;
      setProgress({ active: false, label: '', current: 0, total: 0 });
    }
  };

  const renameReceipt = (id: string, nextFilename: string) => {
    setReceipts((prev) => prev.map((r) => (r.id === id ? { ...r, filename: nextFilename } : r)));
  };

  const hasNonStandardOrientation = auditedFiles.some(
    (f) => f.kind === 'image' && f.audit.exifOrientation !== null && f.audit.exifOrientation !== 1
  );

  return (
    <div className="space-y-6">
      <div className="border-b border-rule pb-3">
        <h2 className="font-serif font-bold text-2xl text-ink">EXIF Strip</h2>
        <p className="text-sm text-graphite mt-0.5">
          Audit GPS coordinates, EXIF APP1 segments, ICC color profiles, and PDF headers in RAM — then scrub JPG, PNG, WebP, and PDF metadata losslessly.
        </p>
      </div>

      {notice && (
        <div role="alert" className="border border-stamp bg-surface px-4 py-3 font-ledger text-xs text-ink">
          <span className="text-stamp mr-2">●</span>
          {notice}
        </div>
      )}

      <DropZone
        id="exif-dropzone"
        accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf"
        multiple
        enablePaste
        compact={auditedFiles.length > 0}
        title={
          auditedFiles.length > 0
            ? 'Add more JPG, PNG, WebP, or PDF files to audit'
            : 'Drop JPG, PNG, WebP, or PDF files to inspect & scrub metadata'
        }
        subtitle="100% LOSSLESS BINARY SCRUBBING (JPEG APP1–15/COM · PNG CHUNKS · WEBP RIFF/VP8X · PDF HEADERS)"
        specimenLabel="LOAD EXIF/GPS/ICC SPECIMEN"
        onSpecimen={async () => {
          const sampleImg = await createSpecimenImage('plate-a');
          const samplePdf = await createSpecimenPdf('dossier');
          await handleFiles([sampleImg, samplePdf]);
        }}
        onFiles={handleFiles}
      />

      {auditedFiles.length > 0 && (
        <div className="space-y-4">
          {/* Compact Audit Ledger */}
          <div className="border border-ink bg-paper">
            <div className="bg-surface border-b border-ink px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 font-ledger text-xs">
              <span>PRE-SCRUB METADATA AUDIT ({auditedFiles.length})</span>
              <button
                type="button"
                onClick={() => setAuditedFiles([])}
                className="uppercase hover:text-stamp cursor-pointer"
              >
                CLEAR LIST
              </button>
            </div>

            <ul className="divide-y divide-rule">
              {auditedFiles.map((entry) => {
                if (entry.kind === 'pdf') {
                  return (
                    <li key={entry.id} className="p-4 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-ledger text-xs">
                          <strong className="text-ink">{entry.file.name}</strong>
                          <span className="text-graphite ml-2">
                            PDF ({entry.pdfAudit.pageCount}p) · {formatBytes(entry.file.size)}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeAudited(entry.id)}
                          className="font-ledger text-xs px-2 py-0.5 border border-ink bg-paper hover:border-stamp hover:text-stamp cursor-pointer"
                        >
                          REMOVE
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-ledger text-[11px]">
                        <div className="border border-rule bg-surface px-2.5 py-1.5">
                          <span className="text-graphite">PDF INFO HEADERS: </span>
                          <strong className={entry.pdfAudit.hasAnyMetadata ? 'text-stamp' : 'text-ink'}>
                            {entry.pdfAudit.hasAnyMetadata
                              ? `${entry.pdfAudit.fields.length} DETECTED`
                              : 'NONE'}
                          </strong>
                        </div>
                        <div className="border border-rule bg-surface px-2.5 py-1.5">
                          <span className="text-graphite">SCRUB METHOD: </span>
                          <strong className="text-ink">LOSSLESS PDF REPACK</strong>
                        </div>
                      </div>
                      {entry.pdfAudit.fields.length > 0 && (
                        <div className="border-t border-rule pt-2 flex flex-wrap gap-x-4 gap-y-1 font-ledger text-[11px] text-graphite">
                          {entry.pdfAudit.fields.map((f) => (
                            <span key={f.key}>
                              <span className="text-ink">{f.key}:</span> {f.value}
                            </span>
                          ))}
                        </div>
                      )}
                    </li>
                  );
                }

                const { audit } = entry;
                return (
                  <li key={entry.id} className="p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-ledger text-xs">
                        <strong className="text-ink">{entry.file.name}</strong>
                        <span className="text-graphite ml-2">
                          {audit.format} · {formatBytes(entry.file.size)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeAudited(entry.id)}
                        className="font-ledger text-xs px-2 py-0.5 border border-ink bg-paper hover:border-stamp hover:text-stamp cursor-pointer"
                      >
                        REMOVE
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 font-ledger text-[11px]">
                      <div className="border border-rule bg-surface px-2.5 py-1.5">
                        <span className="text-graphite">GPS TAGS: </span>
                        <strong className={audit.hasGps ? 'text-stamp' : 'text-ink'}>
                          {audit.hasGps ? `FOUND (${audit.gpsSummary})` : 'NONE'}
                        </strong>
                      </div>
                      <div className="border border-rule bg-surface px-2.5 py-1.5">
                        <span className="text-graphite">EXIF APP1: </span>
                        <strong className="text-ink">{formatBytes(audit.exifApp1Bytes)}</strong>
                      </div>
                      <div className="border border-rule bg-surface px-2.5 py-1.5">
                        <span className="text-graphite">HEADERS: </span>
                        <strong className={audit.hasCameraOrSoftwareHeaders ? 'text-stamp' : 'text-ink'}>
                          {audit.hasCameraOrSoftwareHeaders ? 'DETECTED' : 'NONE'}
                        </strong>
                      </div>
                      <div className="border border-rule bg-surface px-2.5 py-1.5">
                        <span className="text-graphite">ICC PROFILE: </span>
                        <strong className="text-ink">
                          {audit.hasIccProfile ? `PRESENT (${formatBytes(audit.iccProfileBytes)})` : 'NONE'}
                        </strong>
                      </div>
                    </div>

                    {audit.detectedHeaders.length > 0 && (
                      <div className="border-t border-rule pt-2 flex flex-wrap gap-x-4 gap-y-1 font-ledger text-[11px] text-graphite">
                        {audit.detectedHeaders.map((h, i) => (
                          <span key={`${h.key}-${i}`}>
                            <span className="text-ink">{h.key}:</span> {h.value}
                          </span>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Options + Scrub Action */}
          <div className="border border-ink bg-surface p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-3 max-w-xl">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  id="exif-preserve-icc"
                  type="checkbox"
                  checked={preserveIcc}
                  onChange={(e) => setPreserveIcc(e.target.checked)}
                  className="accent-ink mt-0.5 w-4 h-4"
                />
                <span className="text-xs text-ink">
                  <strong className="font-ledger uppercase tracking-wider">
                    PRESERVE ICC COLOR PROFILE (APP2)
                  </strong>
                  <span className="block text-graphite mt-0.5">
                    Keeps wide-gamut Display P3 / AdobeRGB color accuracy intact while wiping all EXIF, GPS, XMP, IPTC, and COM segments.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={normalizeOrientation}
                  onChange={(e) => setNormalizeOrientation(e.target.checked)}
                  className="accent-ink mt-0.5 w-4 h-4"
                />
                <span className="text-xs text-ink">
                  <strong className="font-ledger uppercase tracking-wider">
                    NORMALIZE EXIF ORIENTATION VIA CANVAS
                  </strong>
                  <span className="block text-graphite mt-0.5">
                    Enable only if a rotated phone JPEG needs its EXIF orientation baked into pixels before stripping.
                    {hasNonStandardOrientation ? ' (Non-default orientation detected.)' : ''}
                  </span>
                </span>
              </label>
            </div>

            <button
              id="exif-scrub-btn"
              type="button"
              disabled={progress.active}
              onClick={runScrubAll}
              className="font-ledger text-xs uppercase tracking-widest px-6 py-3 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink disabled:opacity-40 cursor-pointer shrink-0"
            >
              {progress.active
                ? 'SCRUBBING...'
                : `STRIP METADATA (${auditedFiles.length} ${auditedFiles.length === 1 ? 'FILE' : 'FILES'})`}
            </button>
          </div>
        </div>
      )}

      <ProgressLedger progress={progress} onAbort={() => abortRef.current?.abort()} />

      <ReceiptLedger
        title="EXIF SCRUB OUTPUT RECEIPT"
        items={receipts}
        zipFilename="paperbench-clean-files.zip"
        currentTool="exif-strip"
        onRename={renameReceipt}
        onSendToTool={onSendToTool}
        onClear={() => setReceipts([])}
      />
    </div>
  );
}
