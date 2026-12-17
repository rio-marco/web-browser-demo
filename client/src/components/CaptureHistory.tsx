import { Clock3, RefreshCw, Trash2 } from 'lucide-react';
import type { CaptureHistoryEntry } from '../types';

interface CaptureHistoryProps {
  entries: CaptureHistoryEntry[];
  selectedId: string | null;
  disabled?: boolean;
  onSelect: (entry: CaptureHistoryEntry) => void;
  onUseUrl: (url: string) => void;
  onDelete: (entry: CaptureHistoryEntry) => void;
  onClear: () => void;
  onRefresh: () => void;
}

function formatAttemptedAt(timestamp: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}

export function CaptureHistory({ entries, selectedId, disabled = false, onSelect, onUseUrl, onDelete, onClear, onRefresh }: CaptureHistoryProps) {
  return (
    <section className="mt-6 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-card" aria-labelledby="history-heading">
      <div className="flex flex-col gap-3 border-b border-gray-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between md:px-6">
        <div>
          <h2 id="history-heading" className="text-base font-semibold text-gray-900">Capture History</h2>
          <p className="mt-0.5 text-sm text-gray-500">Recent URLs submitted for screenshot capture.</p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            <RefreshCw size={15} />
            Refresh history
          </button>
          <button
            type="button"
            onClick={onClear}
            disabled={entries.length === 0}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Trash2 size={15} />
            Clear history
          </button>
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="px-5 py-10 text-center md:px-6">
          <Clock3 size={22} className="mx-auto text-gray-400" />
          <p className="mt-3 text-sm font-medium text-gray-700">No capture history yet</p>
          <p className="mt-1 text-sm text-gray-500">Submitted URLs will appear here.</p>
        </div>
      ) : (
        <ul className="divide-y divide-gray-100">
          {entries.map((entry) => (
            <li key={entry.id} className={`flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between md:px-6 ${selectedId === entry.id ? 'bg-blue-50/70' : ''}`}>
              <button
                type="button"
                onClick={() => onSelect(entry)}
                disabled={disabled}
                aria-pressed={selectedId === entry.id}
                aria-label={`Select ${entry.hostname} capture`}
                className="min-w-0 flex-1 rounded-lg text-left disabled:cursor-not-allowed"
              >
                <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-gray-900">{entry.hostname}</h3>
                  {selectedId === entry.id && <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-800">Selected</span>}
                  <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                    entry.status === 'success'
                      ? 'bg-green-100 text-green-800'
                      : entry.status === 'failed'
                        ? 'bg-red-100 text-red-800'
                        : 'bg-blue-100 text-blue-800'
                  }`}>
                    {entry.status === 'success' ? 'Success' : entry.status === 'failed' ? 'Failed' : 'Capturing'}
                  </span>
                </div>
                <p className="mt-1 break-all text-sm text-gray-600">{entry.url}</p>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
                  <span>Last attempted: {formatAttemptedAt(entry.lastAttemptedAt)}</span>
                  <span>{entry.captureCount} {entry.captureCount === 1 ? 'attempt' : 'attempts'}</span>
                  {entry.screenshotId && <span>Screenshot saved</span>}
                </div>
                </div>
              </button>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => onUseUrl(entry.url)}
                  className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  Use URL
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(entry)}
                  aria-label={`Delete ${entry.hostname} from history`}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-gray-300 text-gray-600 hover:bg-gray-50 hover:text-red-700"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
