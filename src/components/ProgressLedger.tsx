import type { ProgressState } from '../types.ts';

interface ProgressLedgerProps {
  progress: ProgressState;
  onAbort?: () => void;
}

export function ProgressLedger({ progress, onAbort }: ProgressLedgerProps) {
  if (!progress.active) return null;

  const pct =
    progress.total > 0
      ? Math.max(0, Math.min(100, Math.round((progress.current / progress.total) * 100)))
      : 0;

  return (
    <div
      role="status"
      aria-live="polite"
      className="border border-ink bg-surface px-4 py-3 space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 font-ledger text-xs text-ink">
        <span className="uppercase tracking-wider">{progress.label}</span>
        <div className="flex items-center gap-3">
          {progress.total > 0 && (
            <span>
              {progress.current} / {progress.total} ({pct}%)
            </span>
          )}
          {onAbort && progress.cancellable !== false && (
            <button
              type="button"
              onClick={onAbort}
              className="px-2 py-0.5 border border-stamp text-stamp bg-paper hover:bg-stamp hover:text-paper uppercase tracking-wider text-[11px] cursor-pointer"
            >
              ABORT
            </button>
          )}
        </div>
      </div>
      <div className="w-full h-2 border border-ink bg-paper overflow-hidden">
        <div
          className="h-full bg-ink transition-[width] duration-100"
          style={{ width: progress.total > 0 ? `${pct}%` : '35%' }}
        />
      </div>
    </div>
  );
}
