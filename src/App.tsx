import { useCallback, useEffect, useState } from 'react';
import type { HandoffFile, ToolId } from './types.ts';
import { PdfOrganizeTool } from './components/tools/PdfOrganizeTool.tsx';
import { PdfCompressTool } from './components/tools/PdfCompressTool.tsx';
import { PdfImagesTool } from './components/tools/PdfImagesTool.tsx';
import { ImageConvertTool } from './components/tools/ImageConvertTool.tsx';
import { ExifStripTool } from './components/tools/ExifStripTool.tsx';

interface ToolTab {
  id: ToolId;
  label: string;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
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
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [handoff, setHandoff] = useState<{ target: ToolId; payload: HandoffFile } | null>(null);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onInstallPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setInstallPrompt(null);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('beforeinstallprompt', onInstallPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onInstallPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => setActiveTool(readToolFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const selectTool = useCallback((id: ToolId) => {
    setActiveTool(id);
    if (window.location.hash !== `#${id}`) {
      window.history.replaceState(null, '', `#${id}`);
    }
  }, []);

  const handleSendToTool = useCallback(
    (target: ToolId, file: File) => {
      setHandoff({ target, payload: { id: crypto.randomUUID(), file } });
      selectTool(target);
    },
    [selectTool]
  );

  const handleConsumeHandoff = useCallback(() => {
    setHandoff(null);
  }, []);

  const handleInstallClick = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') setInstallPrompt(null);
  };

  const activeHandoff = handoff?.target === activeTool ? handoff.payload : null;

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

          <div className="flex flex-wrap items-center gap-2">
            {installPrompt && (
              <button
                id="pwa-install-btn"
                type="button"
                onClick={handleInstallClick}
                className="font-ledger text-[11px] uppercase tracking-wider px-2.5 py-1.5 border border-ink bg-ink text-paper hover:bg-paper hover:text-ink cursor-pointer"
              >
                INSTALL APP
              </button>
            )}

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
        </div>
      </header>

      {/* Tool Navigation Rail */}
      <nav aria-label="PaperBench Tools" className="bg-surface border-b border-ink">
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
        {activeTool === 'pdf-organize' && (
          <PdfOrganizeTool
            handoff={activeHandoff}
            onConsumeHandoff={handleConsumeHandoff}
            onSendToTool={handleSendToTool}
          />
        )}
        {activeTool === 'pdf-compress' && (
          <PdfCompressTool
            handoff={activeHandoff}
            onConsumeHandoff={handleConsumeHandoff}
            onSendToTool={handleSendToTool}
          />
        )}
        {activeTool === 'pdf-images' && (
          <PdfImagesTool
            handoff={activeHandoff}
            onConsumeHandoff={handleConsumeHandoff}
            onSendToTool={handleSendToTool}
          />
        )}
        {activeTool === 'image-convert' && (
          <ImageConvertTool
            handoff={activeHandoff}
            onConsumeHandoff={handleConsumeHandoff}
            onSendToTool={handleSendToTool}
          />
        )}
        {activeTool === 'exif-strip' && (
          <ExifStripTool
            handoff={activeHandoff}
            onConsumeHandoff={handleConsumeHandoff}
            onSendToTool={handleSendToTool}
          />
        )}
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
