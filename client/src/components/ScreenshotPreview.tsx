import { ZoomIn, ZoomOut, Maximize2, Monitor, Image as ImageIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ScreenshotMeta } from '../types';

type FitMode = 'width' | 'screen' | 'actual';

export function ScreenshotPreview({ meta }: { meta: ScreenshotMeta }) {
  const [zoom, setZoom] = useState(100);
  const [fit, setFit] = useState<FitMode>('width');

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
          <img
            src={meta.screenshotUrl}
            alt={`Full page screenshot of ${meta.finalUrl || meta.sourceUrl}`}
            style={imgStyle}
            className="block bg-white shadow-lg border border-gray-200 rounded-sm mx-auto"
          />
        </div>
      </div>
    </div>
  );
}
