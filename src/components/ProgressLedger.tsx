import type { ProgressState } from '../types.ts';

interface ProgressLedgerProps {
  progress: ProgressState;
}

export function ProgressLedger({ progress }: ProgressLedgerProps) {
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
      <div className="flex items-center justify-between gap-2 font-ledger text-xs text-ink">
        <span className="uppercase tracking-wider">{progress.label}</span>
        {progress.total > 0 && (
          <span>
            {progress.current} / {progress.total} ({pct}%)
          </span>
        )}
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
