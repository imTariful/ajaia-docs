import { BookmarkPlus, History, RotateCcw, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError, api } from '../lib/api';
import type { DocumentVersionDetail, DocumentVersionSummary } from '../types';

interface VersionHistoryPanelProps {
  documentId: string;
  canEdit: boolean;
  canRestoreVersions: boolean;
  currentRevision: number;
  versions: DocumentVersionSummary[];
  loading: boolean;
  onRefreshVersions: () => Promise<void>;
  onVersionRestored: (restored: {
    revision: number;
    title: string;
    content_json: Record<string, unknown>;
    updated_at: string;
  }) => void;
  onClose: () => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function extractPreviewLines(node: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const walk = (item: Record<string, unknown>): string => {
    if (item.type === 'text' && typeof item.text === 'string') {
      return item.text;
    }
    if (Array.isArray(item.content)) {
      const children = item.content as Array<Record<string, unknown>>;
      if (item.type === 'paragraph' || item.type === 'heading') {
        const line = children.map((c) => walk(c)).join('').trim();
        if (line) lines.push(line);
        return '';
      }
      return children.map((c) => walk(c)).join(' ');
    }
    return '';
  };
  walk(node);
  return lines.slice(0, 12);
}

export function VersionHistoryPanel({
  documentId,
  canEdit,
  canRestoreVersions,
  currentRevision,
  versions,
  loading,
  onRefreshVersions,
  onVersionRestored,
  onClose,
  onNotify,
}: VersionHistoryPanelProps) {
  const [checkpointLabel, setCheckpointLabel] = useState('');
  const [savingCheckpoint, setSavingCheckpoint] = useState(false);

  const [selectedDetail, setSelectedDetail] = useState<DocumentVersionDetail | null>(null);
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  const handleSaveCheckpoint = async (e: FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    setSavingCheckpoint(true);
    try {
      const label = checkpointLabel.trim() || `Checkpoint r${currentRevision}`;
      await api.versions.createCheckpoint(documentId, label);
      setCheckpointLabel('');
      await onRefreshVersions();
      onNotify('success', `Saved checkpoint "${label}".`);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not save checkpoint.');
    } finally {
      setSavingCheckpoint(false);
    }
  };

  const handleInspect = async (versionId: string) => {
    if (selectedDetail?.id === versionId) {
      setSelectedDetail(null);
      return;
    }
    setLoadingDetailId(versionId);
    try {
      const res = await api.versions.get(documentId, versionId);
      setSelectedDetail(res.version);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to load version preview.');
    } finally {
      setLoadingDetailId(null);
    }
  };

  const handleRestore = async (version: DocumentVersionDetail) => {
    if (!canRestoreVersions) return;
    setRestoring(true);
    try {
      const res = await api.versions.restore(documentId, version.id);
      onVersionRestored(res);
      setSelectedDetail(null);
      await onRefreshVersions();
      onNotify('success', `Restored revision ${version.revision} as revision ${res.revision}.`);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not restore version.');
    } finally {
      setRestoring(false);
    }
  };

  return (
    <aside aria-label="Document version history" className="w-80 lg:w-96 shrink-0">
      <div className="sticky top-28 rounded-xl border border-slate-200 bg-white flex flex-col max-h-[calc(100vh-8.5rem)]">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-slate-500" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-slate-900">Version History</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Close version history"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {canEdit && (
          <form onSubmit={handleSaveCheckpoint} className="border-b border-slate-100 p-4 flex gap-2">
            <input
              type="text"
              value={checkpointLabel}
              onChange={(e) => setCheckpointLabel(e.target.value)}
              placeholder="Checkpoint label (e.g. Ready for review)"
              maxLength={120}
              aria-label="Version checkpoint label"
              className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingCheckpoint}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 shrink-0"
            >
              <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Save
            </button>
          </form>
        )}

        {selectedDetail && (
          <div className="border-b border-slate-200 bg-slate-50 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-900">
                Preview · Rev <span className="font-mono tabular-nums">{selectedDetail.revision}</span>
              </p>
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                className="text-xs text-slate-500 hover:text-slate-800"
              >
                Close preview
              </button>
            </div>
            <p className="text-xs font-medium text-slate-700 truncate">{selectedDetail.title}</p>
            <div className="rounded-lg border border-slate-200 bg-white p-2.5 max-h-40 overflow-y-auto text-xs text-slate-700 space-y-1.5">
              {extractPreviewLines(selectedDetail.content_json).length === 0 ? (
                <p className="italic text-slate-400">Empty document</p>
              ) : (
                extractPreviewLines(selectedDetail.content_json).map((line, i) => (
                  <p key={i} className="leading-relaxed">
                    {line}
                  </p>
                ))
              )}
            </div>
            {canRestoreVersions && selectedDetail.revision !== currentRevision && (
              <button
                type="button"
                disabled={restoring}
                onClick={() => void handleRestore(selectedDetail)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                {restoring
                  ? 'Restoring...'
                  : `Restore revision ${selectedDetail.revision}`}
              </button>
            )}
          </div>
        )}

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {loading ? (
            <div className="p-4 space-y-2.5">
              <div className="h-12 rounded-lg bg-slate-100 animate-pulse" />
              <div className="h-12 rounded-lg bg-slate-100 animate-pulse" />
            </div>
          ) : versions.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-500">
              No saved versions recorded yet.
            </p>
          ) : (
            versions.map((ver) => {
              const isCurrent = ver.revision === currentRevision;
              const isSelected = selectedDetail?.id === ver.id;
              return (
                <button
                  key={ver.id}
                  type="button"
                  onClick={() => void handleInspect(ver.id)}
                  className={`w-full text-left px-4 py-3 transition-colors hover:bg-slate-50 ${
                    isSelected ? 'bg-blue-50/70' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 truncate">
                      {ver.summary}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                      {isCurrent ? `Rev ${ver.revision} (Current)` : `Rev ${ver.revision}`}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {ver.created_by_name}
                    {' · '}
                    <span className="font-mono tabular-nums">{formatDateTime(ver.created_at)}</span>
                    {loadingDetailId === ver.id ? ' · Loading...' : ''}
                  </p>
                </button>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
}
