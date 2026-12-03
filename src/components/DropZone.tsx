import { useEffect, useRef, useState } from 'react';

interface DropZoneProps {
  id: string;
  accept: string;
  multiple?: boolean;
  title: string;
  subtitle: string;
  enablePaste?: boolean;
  compact?: boolean;
  specimenLabel?: string;
  onSpecimen?: () => void;
  onFiles: (files: File[]) => void;
}

export function DropZone({
  id,
  accept,
  multiple = true,
  title,
  subtitle,
  enablePaste = false,
  compact = false,
  specimenLabel,
  onSpecimen,
  onFiles
}: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  useEffect(() => {
    if (!enablePaste) return;
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const items = Array.from(e.clipboardData?.items ?? []);
      const files = items
        .filter((it) => it.kind === 'file')
        .map((it) => it.getAsFile())
        .filter((f): f is File => Boolean(f));
      if (files.length > 0) {
        e.preventDefault();
        onFiles(files);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [enablePaste, onFiles]);

  const openPicker = () => inputRef.current?.click();

  return (
    <div
      id={id}
      role="button"
      tabIndex={0}
      aria-label={title}
      onClick={openPicker}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openPicker();
        }
      }}
      onDragEnter={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragOver(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isDragOver) setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragOver(false);
        const dropped = Array.from(e.dataTransfer.files);
        if (dropped.length > 0) onFiles(dropped);
      }}
      className={[
        'border border-dashed border-ink cursor-pointer transition-colors select-none',
        isDragOver ? 'bg-surface' : 'bg-paper hover:bg-surface',
        compact
          ? 'px-4 py-3 flex flex-wrap items-center justify-between gap-3'
          : 'px-6 py-10 flex flex-col items-center justify-center text-center gap-3'
      ].join(' ')}
    >
      <input
        ref={inputRef}
        id={`${id}-input`}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) onFiles(picked);
          e.target.value = '';
        }}
      />

      <div className={compact ? 'text-left' : 'space-y-1'}>
        <p className="font-serif font-bold text-base text-ink">{title}</p>
        <p className="font-ledger text-xs text-graphite">
          {subtitle}
          {enablePaste ? ' · PASTE WITH CTRL+V' : ''}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          id={`${id}-pick`}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            openPicker();
          }}
          className="font-ledger text-xs uppercase tracking-wider px-3.5 py-2 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink cursor-pointer"
        >
          {compact ? '+ ADD FILES' : 'SELECT FILES'}
        </button>

        {onSpecimen && (
          <button
            id={`${id}-specimen`}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSpecimen();
            }}
            className="font-ledger text-xs uppercase tracking-wider px-3.5 py-2 border border-ink bg-paper text-ink hover:bg-surface cursor-pointer"
          >
            {specimenLabel || 'LOAD SPECIMEN'}
          </button>
        )}
      </div>
    </div>
  );
}
