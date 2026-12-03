import { useEffect, useState } from 'react';
import type { ToolId } from './types.ts';
import { PdfOrganizeTool } from './components/tools/PdfOrganizeTool.tsx';
import { PdfCompressTool } from './components/tools/PdfCompressTool.tsx';
import { PdfImagesTool } from './components/tools/PdfImagesTool.tsx';
import { ImageConvertTool } from './components/tools/ImageConvertTool.tsx';
import { ExifStripTool } from './components/tools/ExifStripTool.tsx';

interface ToolTab {
  id: ToolId;
  label: string;
}

const TOOL_TABS: ToolTab[] = [
  { id: 'pdf-organize', label: 'PDF ORGANIZE' },
  { id: 'pdf-compress', label: 'PDF COMPRESS' },
  { id: 'pdf-images', label: 'PDF ↔ IMAGES' },
  { id: 'image-convert', label: 'IMAGE CONVERT' },
  { id: 'exif-strip', label: 'EXIF STRIP' }
];

function readToolFromHash(): ToolId {
  const hash = window.location.hash.replace(/^#/, '') as ToolId;
  return TOOL_TABS.some((t) => t.id === hash) ? hash : 'pdf-organize';
}

export default function App() {
  const [activeTool, setActiveTool] = useState<ToolId>(() => readToolFromHash());
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => setActiveTool(readToolFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const selectTool = (id: ToolId) => {
    setActiveTool(id);
    if (window.location.hash !== `#${id}`) {
      window.history.replaceState(null, '', `#${id}`);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-paper text-ink">
      {/* Masthead */}
      <header className="bg-surface border-b border-ink">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-serif font-bold text-2xl sm:text-[26px] tracking-tight leading-none text-ink">
              PAPERBENCH
            </h1>
            <p className="font-ledger text-[11px] uppercase tracking-widest text-graphite mt-1">
              LOCAL DOCUMENT &amp; IMAGE UTILITY
            </p>
          </div>

          <div
            id="local-status-stamp"
            role="status"
            aria-live="polite"
            className="font-ledger text-[11px] uppercase tracking-wider px-2.5 py-1.5 border border-ink bg-paper text-ink inline-flex items-center gap-1.5"
          >
            <span>[</span>
            <span className="text-stamp leading-none" aria-hidden="true">●</span>
            <span>
              {isOnline ? 'LOCAL ENGINE · 0 BYTES UPLOADED' : 'OFFLINE READY'}
            </span>
            <span>]</span>
          </div>
        </div>
      </header>

      {/* Tool Navigation Rail */}
      <nav
        aria-label="PaperBench Tools"
        className="bg-surface border-b border-ink"
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap gap-2">
          {TOOL_TABS.map((tab) => {
            const isActive = activeTool === tab.id;
            return (
              <button
                key={tab.id}
                id={`tab-${tab.id}`}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => selectTool(tab.id)}
                className={[
                  'font-ledger text-xs uppercase tracking-wider px-3.5 py-2 border border-ink cursor-pointer transition-colors',
                  isActive
                    ? 'bg-ink text-paper border-b-2 border-b-stamp'
                    : 'bg-paper text-ink hover:bg-surface'
                ].join(' ')}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Active Workbench Main */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-7">
        {activeTool === 'pdf-organize' && <PdfOrganizeTool />}
        {activeTool === 'pdf-compress' && <PdfCompressTool />}
        {activeTool === 'pdf-images' && <PdfImagesTool />}
        {activeTool === 'image-convert' && <ImageConvertTool />}
        {activeTool === 'exif-strip' && <ExifStripTool />}
      </main>

      {/* Footer */}
      <footer className="bg-surface border-t border-ink">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2 font-ledger text-[11px] tracking-wider text-graphite">
          <span className="uppercase">ALL PROCESSING RUNS IN BROWSER RAM — FILES NEVER LEAVE THIS DEVICE</span>
          <span className="text-ink normal-case">v1.0 // chryow</span>
        </div>
      </footer>
    </div>
  );
}
