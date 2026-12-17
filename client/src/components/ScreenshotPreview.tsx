import { ZoomIn, ZoomOut, Maximize2, Monitor, Image as ImageIcon, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ScreenshotMeta } from '../types';

type FitMode = 'width' | 'screen' | 'actual';

export function ScreenshotPreview({ meta, title = 'Screenshot' }: { meta: ScreenshotMeta; title?: string }) {
  const [zoom, setZoom] = useState(100);
  const [fit, setFit] = useState<FitMode>('width');
  const [modalOpen, setModalOpen] = useState(false);
  const [modalZoom, setModalZoom] = useState(100);

  useEffect(() => {
    if (!modalOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setModalOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [modalOpen]);

  const imgStyle = useMemo(() => {
    if (fit === 'actual') return { width: `${meta.width}px`, maxWidth: 'none' };
    if (fit === 'screen') return { width: '100%', maxWidth: '100%', maxHeight: '72vh', objectFit: 'contain' as const };
    // width
    return { width: `${zoom}%`, maxWidth: '100%' };
  }, [fit, zoom, meta.width]);

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-4 py-3 bg-gray-50/70">
        <div className="flex items-center gap-2 text-sm text-gray-700">
          <ImageIcon size={16} className="text-gray-500" />
          <span className="font-semibold text-gray-800">{title}</span>
          <span className="text-gray-300">|</span>
          <span className="font-medium">{meta.width} × {meta.height}px</span>
          <span className="text-gray-300">|</span>
          <span className="text-gray-500">Captured {new Date(meta.capturedAt).toLocaleString()}</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-gray-200 bg-white p-0.5">
            <button aria-label="Fit to width" onClick={() => { setFit('width'); setZoom(100); }} className={`px-2.5 py-1.5 text-xs rounded-md ${fit === 'width' ? 'bg-gray-900 text-white' : 'text-gray-700 hover:bg-gray-50'}`}>Fit width</button>
            <button aria-label="Fit to screen" onClick={() => setFit('screen')} className={`px-2.5 py-1.5 text-xs rounded-md inline-flex items-center gap-1 ${fit === 'screen' ? 'bg-gray-900 text-white' : 'text-gray-700 hover:bg-gray-50'}`}><Monitor size={13} />Fit screen</button>
            <button aria-label="Actual size" onClick={() => setFit('actual')} className={`px-2.5 py-1.5 text-xs rounded-md inline-flex items-center gap-1 ${fit === 'actual' ? 'bg-gray-900 text-white' : 'text-gray-700 hover:bg-gray-50'}`}><Maximize2 size={13} />Actual</button>
          </div>
          <div className="inline-flex items-center rounded-lg border border-gray-200 bg-white">
            <button aria-label="Zoom out" onClick={() => { setFit('width'); setZoom((z) => Math.max(25, z - 10)); }} className="p-2 text-gray-700 hover:bg-gray-50 rounded-l-lg"><ZoomOut size={15} /></button>
            <span className="px-2 text-xs text-gray-600 w-12 text-center">{fit === 'width' ? `${zoom}%` : '—'}</span>
            <button aria-label="Zoom in" onClick={() => { setFit('width'); setZoom((z) => Math.min(200, z + 10)); }} className="p-2 text-gray-700 hover:bg-gray-50 rounded-r-lg"><ZoomIn size={15} /></button>
          </div>
        </div>
      </div>
      <div className="bg-[#eef1f4] p-4 md:p-6 overflow-auto max-h-[75vh]" data-testid="preview-scroll">
        <div className={`mx-auto ${fit === 'screen' ? 'flex justify-center' : ''}`} style={{ width: fit === 'width' ? '100%' : undefined }}>
          <button
            type="button"
            onClick={() => { setModalZoom(100); setModalOpen(true); }}
            aria-label={`Open ${title} in zoom view`}
            className="mx-auto block max-w-full cursor-zoom-in border-0 bg-transparent p-0"
          >
            <img
              src={meta.screenshotUrl}
              alt={`${title} screenshot of ${meta.finalUrl || meta.sourceUrl}`}
              style={imgStyle}
              className="block bg-white shadow-lg border border-gray-200 rounded-sm mx-auto"
            />
          </button>
        </div>
      </div>
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/80 p-3 sm:p-6"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setModalOpen(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label={`${title} zoom view`}
            className="flex max-h-full w-full max-w-6xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-4 border-b border-gray-200 px-4 py-3">
              <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Zoom out modal image"
                  onClick={() => setModalZoom((value) => Math.max(25, value - 25))}
                  className="rounded-lg border border-gray-200 p-2 text-gray-700 hover:bg-gray-50"
                >
                  <ZoomOut size={16} />
                </button>
                <span className="w-12 text-center text-xs text-gray-600">{modalZoom}%</span>
                <button
                  type="button"
                  aria-label="Zoom in modal image"
                  onClick={() => setModalZoom((value) => Math.min(300, value + 25))}
                  className="rounded-lg border border-gray-200 p-2 text-gray-700 hover:bg-gray-50"
                >
                  <ZoomIn size={16} />
                </button>
                <button
                  type="button"
                  aria-label="Close zoom view"
                  onClick={() => setModalOpen(false)}
                  className="ml-1 rounded-lg border border-gray-200 p-2 text-gray-700 hover:bg-gray-50"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="overflow-auto bg-[#eef1f4] p-4 text-center">
              <img
                src={meta.screenshotUrl}
                alt={`${title} screenshot enlarged`}
                style={{ width: `${modalZoom}%`, maxWidth: 'none' }}
                className="mx-auto h-auto border border-gray-300 bg-white shadow-lg"
              />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
