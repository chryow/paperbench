import { useState } from 'react';
import type { ReceiptItem, ToolId } from '../types.ts';
import { formatBytes, formatCompressionDelta, sanitizeFilename } from '../lib/format.ts';
import { downloadBlob, downloadZipBundle } from '../lib/download.ts';

interface ReceiptLedgerProps {
  title?: string;
  items: ReceiptItem[];
  zipFilename?: string;
  currentTool?: ToolId;
  onRename?: (id: string, nextFilename: string) => void;
  onSendToTool?: (target: ToolId, file: File) => void;
  onClear: () => void;
}

function getHandoffTargets(
  item: ReceiptItem,
  currentTool?: ToolId
): Array<{ tool: ToolId; label: string }> {
  const lower = item.filename.toLowerCase();
  const isPdf = item.blob.type === 'application/pdf' || lower.endsWith('.pdf');
  const isImg =
    item.blob.type.startsWith('image/') ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.webp');

  const targets: Array<{ tool: ToolId; label: string }> = [];
  if (isPdf) {
    if (currentTool !== 'pdf-compress') targets.push({ tool: 'pdf-compress', label: '→ COMPRESS' });
    if (currentTool !== 'pdf-organize') targets.push({ tool: 'pdf-organize', label: '→ ORGANIZE' });
    if (currentTool !== 'exif-strip') targets.push({ tool: 'exif-strip', label: '→ SCRUB' });
  } else if (isImg) {
    if (currentTool !== 'exif-strip') targets.push({ tool: 'exif-strip', label: '→ EXIF STRIP' });
    if (currentTool !== 'image-convert') targets.push({ tool: 'image-convert', label: '→ CONVERT' });
    if (currentTool !== 'pdf-images') targets.push({ tool: 'pdf-images', label: '→ PDF' });
  }
  return targets.slice(0, 2);
}

export function ReceiptLedger({
  title = 'OUTPUT RECEIPT LEDGER',
  items,
  zipFilename = 'paperbench-export.zip',
  currentTool,
  onRename,
  onSendToTool,
  onClear
}: ReceiptLedgerProps) {
  const [isZipping, setIsZipping] = useState(false);

  if (items.length === 0) return null;

  const totalBefore = items.reduce((sum, item) => sum + item.beforeBytes, 0);
  const totalAfter = items.reduce((sum, item) => sum + item.afterBytes, 0);
  const totalDelta = formatCompressionDelta(totalBefore, totalAfter);

  const handleDownloadAllZip = async () => {
    if (isZipping) return;
    setIsZipping(true);
    try {
      await downloadZipBundle(
        items.map((item) => ({ name: item.filename, data: item.blob })),
        zipFilename
      );
    } finally {
      setIsZipping(false);
    }
  };

  return (
    <section aria-label={title} className="border border-ink bg-paper">
      {/* Receipt Header */}
      <div className="bg-surface border-b border-ink px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-stamp leading-none text-xs" aria-hidden="true">●</span>
          <h3 className="font-ledger text-xs font-semibold uppercase tracking-widest text-ink">
            {title}
          </h3>
        </div>
        <span className="font-ledger text-xs text-graphite">
          {items.length} {items.length === 1 ? 'ITEM' : 'ITEMS'} READY IN RAM
        </span>
      </div>

      {/* Column Headers */}
      <div className="hidden md:grid md:grid-cols-[minmax(0,1.5fr)_165px_150px_auto] gap-3 px-4 py-2 border-b border-rule bg-paper font-ledger text-[11px] uppercase tracking-wider text-graphite">
        <span>FILENAME (CLICK TO RENAME)</span>
        <span>BEFORE → AFTER</span>
        <span>DELTA / SUMMARY</span>
        <span className="text-right">ACTIONS</span>
      </div>

      {/* Receipt Rows */}
      <ul className="divide-y divide-rule">
        {items.map((item) => {
          const delta = formatCompressionDelta(item.beforeBytes, item.afterBytes);
          const handoffs = onSendToTool ? getHandoffTargets(item, currentTool) : [];
          return (
            <li
              key={item.id}
              className="px-4 py-3 grid grid-cols-1 md:grid-cols-[minmax(0,1.5fr)_165px_150px_auto] gap-2 md:gap-3 items-center"
            >
              <div className="min-w-0 space-y-1">
                {onRename ? (
                  <input
                    type="text"
                    aria-label={`Edit output filename for ${item.filename}`}
                    value={item.filename}
                    onChange={(e) => onRename(item.id, e.target.value)}
                    onBlur={(e) =>
                      onRename(item.id, sanitizeFilename(e.target.value, item.filename))
                    }
                    className="w-full font-ledger text-xs font-medium text-ink bg-paper border border-transparent hover:border-rule focus:border-ink px-1 py-0.5 -ml-1"
                  />
                ) : (
                  <p className="font-ledger text-xs font-medium text-ink truncate" title={item.filename}>
                    {item.filename}
                  </p>
                )}
                {item.badge && (
                  <span className="inline-block px-1.5 py-0.5 border border-ink bg-surface font-ledger text-[10px] uppercase tracking-wider text-ink">
                    {item.badge}
                  </span>
                )}
              </div>

              <div className="font-ledger text-xs text-graphite">
                {item.beforeBytes > 0
                  ? `${formatBytes(item.beforeBytes)} → ${formatBytes(item.afterBytes)}`
                  : formatBytes(item.afterBytes)}
              </div>

              <div className="font-ledger text-xs">
                {item.summaryNote ? (
                  <span className="text-ink">{item.summaryNote}</span>
                ) : (
                  <span className={delta.isSmaller ? 'text-ink font-semibold' : 'text-graphite'}>
                    {delta.formatted}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center md:justify-end gap-1.5">
                {handoffs.map((target) => (
                  <button
                    key={target.tool}
                    type="button"
                    onClick={() => {
                      const safeName = sanitizeFilename(item.filename, 'paperbench-file');
                      const file = new File([item.blob], safeName, {
                        type: item.blob.type || 'application/octet-stream'
                      });
                      onSendToTool?.(target.tool, file);
                    }}
                    className="font-ledger text-[10px] uppercase tracking-wider px-2 py-1.5 border border-rule bg-surface text-ink hover:border-ink hover:bg-paper cursor-pointer"
                  >
                    {target.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => downloadBlob(item.blob, item.filename)}
                  className="font-ledger text-[11px] uppercase tracking-wider px-2.5 py-1.5 border border-ink bg-paper text-ink hover:bg-ink hover:text-paper cursor-pointer"
                >
                  DOWNLOAD
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {/* Printed Receipt Total Divider */}
      <div className="border-t border-dashed border-ink bg-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="font-ledger text-xs text-ink flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            TOTAL:{' '}
            <strong>
              {totalBefore > 0
                ? `${formatBytes(totalBefore)} → ${formatBytes(totalAfter)}`
                : formatBytes(totalAfter)}
            </strong>
          </span>
          {totalBefore > 0 && (
            <span className="text-graphite">
              SAVED: <strong className="text-ink">{totalDelta.formatted}</strong>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {items.length > 1 && (
            <button
              type="button"
              disabled={isZipping}
              onClick={handleDownloadAllZip}
              className="font-ledger text-xs uppercase tracking-wider px-3.5 py-1.5 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink disabled:opacity-50 cursor-pointer"
            >
              {isZipping ? 'PACKING ZIP...' : 'DOWNLOAD ALL (.ZIP)'}
            </button>
          )}
          <button
            type="button"
            onClick={onClear}
            className="font-ledger text-xs uppercase tracking-wider px-3 py-1.5 border border-ink bg-paper text-ink hover:border-stamp hover:text-stamp cursor-pointer"
          >
            CLEAR
          </button>
        </div>
      </div>
    </section>
  );
}
