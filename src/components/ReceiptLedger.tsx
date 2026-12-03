import { useState } from 'react';
import type { ReceiptItem } from '../types.ts';
import { formatBytes, formatCompressionDelta } from '../lib/format.ts';
import { downloadBlob, downloadZipBundle } from '../lib/download.ts';

interface ReceiptLedgerProps {
  title?: string;
  items: ReceiptItem[];
  zipFilename?: string;
  onClear: () => void;
}

export function ReceiptLedger({
  title = 'OUTPUT RECEIPT LEDGER',
  items,
  zipFilename = 'paperbench-export.zip',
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
    <section
      aria-label={title}
      className="border border-ink bg-paper"
    >
      {/* Receipt Header */}
      <div className="bg-surface border-b border-ink px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-block w-2 h-2 bg-stamp" aria-hidden="true" />
          <h3 className="font-ledger text-xs font-semibold uppercase tracking-widest text-ink">
            {title}
          </h3>
        </div>
        <span className="font-ledger text-xs text-graphite">
          {items.length} {items.length === 1 ? 'ITEM' : 'ITEMS'} READY IN RAM
        </span>
      </div>

      {/* Column Headers */}
      <div className="hidden sm:grid sm:grid-cols-[minmax(0,1.6fr)_180px_140px_110px] gap-3 px-4 py-2 border-b border-rule bg-paper font-ledger text-[11px] uppercase tracking-wider text-graphite">
        <span>FILENAME</span>
        <span>BEFORE → AFTER</span>
        <span>DELTA / SUMMARY</span>
        <span className="text-right">ACTION</span>
      </div>

      {/* Receipt Rows */}
      <ul className="divide-y divide-rule">
        {items.map((item) => {
          const delta = formatCompressionDelta(item.beforeBytes, item.afterBytes);
          return (
            <li
              key={item.id}
              className="px-4 py-3 grid grid-cols-1 sm:grid-cols-[minmax(0,1.6fr)_180px_140px_110px] gap-2 sm:gap-3 items-center"
            >
              <div className="min-w-0">
                <p className="font-ledger text-xs font-medium text-ink truncate" title={item.filename}>
                  {item.filename}
                </p>
                {item.badge && (
                  <span className="inline-block mt-1 px-1.5 py-0.5 border border-ink bg-surface font-ledger text-[10px] uppercase tracking-wider text-ink">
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

              <div className="sm:text-right">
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
