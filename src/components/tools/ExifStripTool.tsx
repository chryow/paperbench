import { useCallback, useState } from 'react';
import { DropZone } from '../DropZone.tsx';
import { ProgressLedger } from '../ProgressLedger.tsx';
import { ReceiptLedger } from '../ReceiptLedger.tsx';
import type { ProgressState, ReceiptItem } from '../../types.ts';
import { formatBytes, stripExtension, yieldToMain } from '../../lib/format.ts';
import {
  inspectImageMetadata,
  stripJpegMetadataBinary,
  stripPngMetadataBinary,
  type MetadataAudit
} from '../../lib/metadataScrubber.ts';
import { scrubImageViaCanvas } from '../../lib/imageEngine.ts';
import { createSpecimenImage } from '../../lib/samples.ts';

interface AuditedFile {
  id: string;
  file: File;
  buffer: ArrayBuffer;
  audit: MetadataAudit;
}

export function ExifStripTool() {
  const [auditedFiles, setAuditedFiles] = useState<AuditedFile[]>([]);
  const [normalizeOrientation, setNormalizeOrientation] = useState<boolean>(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressState>({
    active: false,
    label: '',
    current: 0,
    total: 0
  });
  const [receipts, setReceipts] = useState<ReceiptItem[]>([]);

  const handleFiles = useCallback(async (incoming: File[]) => {
    const valid = incoming.filter((f) => {
      const lower = f.name.toLowerCase();
      return (
        f.type === 'image/jpeg' ||
        f.type === 'image/png' ||
        f.type === 'image/webp' ||
        lower.endsWith('.jpg') ||
        lower.endsWith('.jpeg') ||
        lower.endsWith('.png') ||
        lower.endsWith('.webp')
      );
    });

    if (valid.length === 0) {
      setNotice('UNSUPPORTED FILE: Drop JPG, PNG, or WebP images to inspect and scrub.');
      return;
    }

    setNotice(null);
    const inspected: AuditedFile[] = [];
    for (const file of valid) {
      const buffer = await file.arrayBuffer();
      const audit = inspectImageMetadata(buffer);
      inspected.push({
        id: crypto.randomUUID(),
        file,
        buffer,
        audit
      });
    }
    setAuditedFiles((prev) => [...prev, ...inspected]);
  }, []);

  const removeAudited = (id: string) => {
    setAuditedFiles((prev) => prev.filter((item) => item.id !== id));
  };

  const runScrubAll = async () => {
    if (auditedFiles.length === 0 || progress.active) return;
    setNotice(null);

    const newReceipts: ReceiptItem[] = [];

    try {
      for (let i = 0; i < auditedFiles.length; i += 1) {
        const entry = auditedFiles[i];
        setProgress({
          active: true,
          label: `SCRUBBING ${entry.file.name.toUpperCase()} (${i + 1} / ${auditedFiles.length})`,
          current: i,
          total: auditedFiles.length
        });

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
            const scrubbed = stripJpegMetadataBinary(entry.buffer);
            outBlob = new Blob([new Uint8Array(scrubbed.bytes)], { type: 'image/jpeg' });
            bytesStripped = scrubbed.bytesStripped;
            verifiedClean = scrubbed.verifiedClean;
            methodNote = `LOSSLESS BINARY · ${formatBytes(bytesStripped)} STRIPPED`;
          }
        } else if (entry.audit.format === 'PNG') {
          outExt = 'png';
          const scrubbed = stripPngMetadataBinary(entry.buffer);
          outBlob = new Blob([new Uint8Array(scrubbed.bytes)], { type: 'image/png' });
          bytesStripped = scrubbed.bytesStripped;
          verifiedClean = scrubbed.verifiedClean;
          methodNote = `LOSSLESS CHUNK SCRUB · ${formatBytes(bytesStripped)} STRIPPED`;
        } else {
          outExt = 'webp';
          outBlob = await scrubImageViaCanvas(entry.file, 'image/webp', 0.94);
          const verifyBuf = await outBlob.arrayBuffer();
          const verify = inspectImageMetadata(verifyBuf);
          bytesStripped = Math.max(0, entry.file.size - outBlob.size);
          verifiedClean = !verify.hasAnyMetadata;
          methodNote = `CLEAN CANVAS ENCODE · ${formatBytes(bytesStripped)} DELTA`;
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
      setNotice(err instanceof Error ? err.message : 'Metadata scrubbing failed.');
    } finally {
      setProgress({ active: false, label: '', current: 0, total: 0 });
    }
  };

  const hasNonStandardOrientation = auditedFiles.some(
    (f) => f.audit.exifOrientation !== null && f.audit.exifOrientation !== 1
  );

  return (
    <div className="space-y-6">
      <div className="border-b border-rule pb-3">
        <h2 className="font-serif font-bold text-2xl text-ink">EXIF Strip</h2>
        <p className="text-sm text-graphite mt-0.5">
          Inspect GPS coordinates, EXIF APP1 segments, and camera headers in memory, then strip metadata losslessly in binary ArrayBuffers.
        </p>
      </div>

      {notice && (
        <div role="alert" className="border border-stamp bg-surface px-4 py-3 font-ledger text-xs text-ink">
          <span className="inline-block w-2 h-2 bg-stamp mr-2 align-middle" />
          {notice}
        </div>
      )}

      <DropZone
        id="exif-dropzone"
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        multiple
        enablePaste
        compact={auditedFiles.length > 0}
        title={
          auditedFiles.length > 0
            ? 'Add more JPG, PNG, or WebP files to audit'
            : 'Drop JPG, PNG, or WebP images to inspect & scrub metadata'
        }
        subtitle="LOSSLESS JPEG APP1–APP15/COM & PNG CHUNK SCRUBBER · ZERO RE-COMPRESSION LOSS"
        specimenLabel="LOAD EXIF/GPS SPECIMEN JPEG"
        onSpecimen={async () => {
          const sample = await createSpecimenImage('plate-a');
          await handleFiles([sample]);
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

                    {/* Compact Structured Readout */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-ledger text-[11px]">
                      <div className="border border-rule bg-surface px-2.5 py-1.5">
                        <span className="text-graphite">GPS TAGS: </span>
                        <strong className={audit.hasGps ? 'text-stamp' : 'text-ink'}>
                          {audit.hasGps ? `FOUND (${audit.gpsSummary})` : 'NONE'}
                        </strong>
                      </div>
                      <div className="border border-rule bg-surface px-2.5 py-1.5">
                        <span className="text-graphite">EXIF APP1 SEGMENT: </span>
                        <strong className="text-ink">{formatBytes(audit.exifApp1Bytes)}</strong>
                      </div>
                      <div className="border border-rule bg-surface px-2.5 py-1.5">
                        <span className="text-graphite">CAMERA/SOFTWARE HEADERS: </span>
                        <strong className={audit.hasCameraOrSoftwareHeaders ? 'text-stamp' : 'text-ink'}>
                          {audit.hasCameraOrSoftwareHeaders ? 'DETECTED' : 'NONE'}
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

          {/* Orientation option + Scrub Action */}
          <div className="border border-ink bg-surface p-4 flex flex-wrap items-center justify-between gap-4">
            <label className="flex items-start gap-2.5 cursor-pointer select-none max-w-xl">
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
                  Default JPEG scrubbing is 100% lossless binary (zero re-compression). Enable this only if a rotated phone JPEG needs its EXIF orientation baked into pixels before stripping.
                  {hasNonStandardOrientation ? ' (Non-default EXIF orientation detected in queue.)' : ''}
                </span>
              </span>
            </label>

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

      <ProgressLedger progress={progress} />

      <ReceiptLedger
        title="EXIF SCRUB OUTPUT RECEIPT"
        items={receipts}
        zipFilename="paperbench-clean-images.zip"
        onClear={() => setReceipts([])}
      />
    </div>
  );
}
