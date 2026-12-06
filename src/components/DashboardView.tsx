import {
  Clock,
  FilePlus2,
  FileText,
  FileUp,
  FolderOpen,
  LayoutGrid,
  List,
  LogOut,
  Menu,
  Search,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import type { DocumentDetail, DocumentScope, DocumentSummary, User } from '../types';
import { ConfirmDialog } from './ConfirmDialog';
import { ImportModal } from './ImportModal';
import { ShareModal } from './ShareModal';

interface DashboardViewProps {
  user: User;
  onOpenDocument: (docId: string) => void;
  onLogout: () => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}

const NAV_ITEMS: Array<{ id: DocumentScope; label: string; icon: typeof FileText }> = [
  { id: 'all', label: 'All Documents', icon: FolderOpen },
  { id: 'owned', label: 'My Documents', icon: FileText },
  { id: 'shared', label: 'Shared with Me', icon: Users },
  { id: 'recent', label: 'Recent Documents', icon: Clock },
];

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function formatRoleLabel(role: DocumentSummary['access_role']): string {
  if (role === 'owner') return 'Owner';
  if (role === 'editor') return 'Editor';
  if (role === 'commenter') return 'Commenter';
  return 'Viewer';
}

export function DashboardView({
  user,
  onOpenDocument,
  onLogout,
  onNotify,
}: DashboardViewProps) {
  const [scope, setScope] = useState<DocumentScope>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<DocumentSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DocumentSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const fetchDocuments = useCallback(async (activeScope: DocumentScope, query: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.documents.list(activeScope, query);
      setDocuments(res.documents);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Failed to load documents.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchDocuments(scope, searchQuery);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [scope, searchQuery, fetchDocuments]);

  const handleCreateDocument = async () => {
    setCreating(true);
    try {
      const res = await api.documents.create('Untitled Document');
      onNotify('success', 'Created new document.');
      onOpenDocument(res.document.id);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not create document.');
    } finally {
      setCreating(false);
    }
  };

  const handleImported = (doc: DocumentDetail, warnings: string[]) => {
    setImportOpen(false);
    if (warnings.length > 0) {
      onNotify('info', `Imported "${doc.title}" with ${warnings.length} formatting note(s).`);
    } else {
      onNotify('success', `Imported "${doc.title}".`);
    }
    onOpenDocument(doc.id);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.documents.delete(deleteTarget.id);
      setDocuments((prev) => prev.filter((d) => d.id !== deleteTarget.id));
      onNotify('success', `Deleted "${deleteTarget.title}".`);
      setDeleteTarget(null);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not delete document.');
    } finally {
      setDeleting(false);
    }
  };

  const activeNav = NAV_ITEMS.find((item) => item.id === scope) || NAV_ITEMS[0];

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between p-4">
      <div>
        <div className="flex items-center justify-between px-2 py-1.5">
          <div className="flex items-center gap-2.5 text-slate-900">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white">
              <FileText className="h-4 w-4" aria-hidden="true" />
            </div>
            <span className="text-base font-bold tracking-tight whitespace-nowrap">Ajaia Docs</span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-2">
          <button
            type="button"
            disabled={creating}
            onClick={handleCreateDocument}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50 whitespace-nowrap"
          >
            <FilePlus2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            {creating ? 'Creating...' : 'New Document'}
          </button>
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              setImportOpen(true);
            }}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 whitespace-nowrap"
          >
            <FileUp className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
            Import File
          </button>
        </div>

        <nav aria-label="Document filters" className="mt-6 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = scope === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setScope(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-100 text-slate-900'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${active ? 'text-blue-600' : 'text-slate-400'}`}
                  aria-hidden="true"
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-slate-200 pt-4 mt-4">
        <div className="px-2">
          <p className="text-sm font-medium text-slate-900 truncate">{user.name}</p>
          <p className="text-xs text-slate-500 truncate">{user.email}</p>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="mt-3 w-full inline-flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600"
        >
          <LogOut className="h-4 w-4 text-slate-400" aria-hidden="true" />
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-200 bg-white">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-64 max-w-full bg-white border-r border-slate-200 h-full">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden rounded-lg p-2 text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                aria-label="Open navigation menu"
              >
                <Menu className="h-5 w-5" />
              </button>
              <h1 className="text-lg font-semibold tracking-tight text-slate-900 truncate">
                {activeNav.label}
              </h1>
            </div>

            <div className="flex items-center gap-2.5 flex-1 max-w-md justify-end">
              <div className="relative flex-1 max-w-xs">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search documents..."
                  aria-label="Search documents"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>

              <div className="hidden sm:flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  aria-label="List view"
                  aria-pressed={viewMode === 'list'}
                  className={`rounded-md p-1.5 transition-colors ${
                    viewMode === 'list'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <List className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  aria-label="Grid view"
                  aria-pressed={viewMode === 'grid'}
                  className={`rounded-md p-1.5 transition-colors ${
                    viewMode === 'grid'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <LayoutGrid className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </header>

        <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8 py-6">
          {/* Quick mobile action strip */}
          <div className="mb-5 flex items-center gap-2 lg:hidden">
            <button
              type="button"
              disabled={creating}
              onClick={handleCreateDocument}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
            >
              <FilePlus2 className="h-4 w-4" aria-hidden="true" />
              New Document
            </button>
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <FileUp className="h-4 w-4 text-slate-500" aria-hidden="true" />
              Import File
            </button>
          </div>

          {loadError ? (
            <div className="rounded-xl border border-red-200 bg-white p-8 text-center">
              <p className="text-sm font-medium text-red-700">{loadError}</p>
              <button
                type="button"
                onClick={() => fetchDocuments(scope, searchQuery)}
                className="mt-4 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Retry
              </button>
            </div>
          ) : loading ? (
            <div className="space-y-2.5" aria-busy="true" aria-label="Loading documents">
              {[1, 2, 3, 4].map((row) => (
                <div
                  key={row}
                  className="h-16 rounded-xl border border-slate-200 bg-white px-5 flex items-center justify-between animate-pulse"
                >
                  <div className="space-y-2 w-1/2">
                    <div className="h-4 bg-slate-200 rounded w-2/3" />
                    <div className="h-3 bg-slate-100 rounded w-1/3" />
                  </div>
                  <div className="h-4 bg-slate-100 rounded w-24" />
                </div>
              ))}
            </div>
          ) : documents.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-14 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500">
                <FileText className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-slate-900">
                {searchQuery.trim()
                  ? 'No matching documents'
                  : scope === 'shared'
                    ? 'Nothing shared with you yet'
                    : 'No documents yet'}
              </h2>
              <p className="mt-1.5 text-sm text-slate-600 max-w-md mx-auto">
                {searchQuery.trim()
                  ? `No documents matched "${searchQuery.trim()}". Try clearing your search filter.`
                  : scope === 'shared'
                    ? 'Documents shared with your account by teammates will appear here.'
                    : 'Create a blank rich-text document or import a .txt, .md, or .docx file to get started.'}
              </p>
              {!searchQuery.trim() && scope !== 'shared' && (
                <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={handleCreateDocument}
                    className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
                  >
                    <FilePlus2 className="h-4 w-4" aria-hidden="true" />
                    New Document
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportOpen(true)}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <FileUp className="h-4 w-4 text-slate-500" aria-hidden="true" />
                    Import File
                  </button>
                </div>
              )}
            </div>
          ) : viewMode === 'list' ? (
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden divide-y divide-slate-100">
              {documents.map((doc) => {
                const isOwner = doc.access_role === 'owner';
                return (
                  <div
                    key={doc.id}
                    className="group flex items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-slate-50/80"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenDocument(doc.id)}
                      className="flex-1 min-w-0 text-left focus-visible:outline-2 focus-visible:outline-blue-600 rounded"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <FileText
                          className="h-4 w-4 shrink-0 text-slate-400 group-hover:text-blue-600 transition-colors"
                          aria-hidden="true"
                        />
                        <span className="text-sm font-semibold text-slate-900 truncate group-hover:text-blue-700">
                          {doc.title}
                        </span>
                      </div>
                      <div className="mt-1 pl-7 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        <span>
                          {isOwner ? 'Owned by you' : `Shared by ${doc.owner_name}`}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatRoleLabel(doc.access_role)}</span>
                        {isOwner && doc.share_count > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {doc.share_count} {doc.share_count === 1 ? 'collaborator' : 'collaborators'}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          Updated {formatDate(doc.updated_at)}
                        </span>
                      </div>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      {(isOwner || doc.can_invite) && (
                        <button
                          type="button"
                          onClick={() => setShareTarget(doc)}
                          aria-label={`Share ${doc.title}`}
                          className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600"
                        >
                          <Share2 className="h-4 w-4" />
                        </button>
                      )}
                      {isOwner && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(doc)}
                          aria-label={`Delete ${doc.title}`}
                          className="rounded-lg p-2 text-slate-500 hover:bg-red-50 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-blue-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {documents.map((doc) => {
                const isOwner = doc.access_role === 'owner';
                return (
                  <div
                    key={doc.id}
                    className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between transition-colors hover:border-slate-300"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenDocument(doc.id)}
                      className="text-left focus-visible:outline-2 focus-visible:outline-blue-600 rounded"
                    >
                      <div className="flex items-start gap-2.5">
                        <FileText className="h-4 w-4 mt-1 shrink-0 text-blue-600" aria-hidden="true" />
                        <h3 className="text-sm font-semibold text-slate-900 line-clamp-2 leading-snug">
                          {doc.title}
                        </h3>
                      </div>
                      <p className="mt-3 text-xs text-slate-500">
                        {isOwner ? 'Owned by you' : `Owner: ${doc.owner_name}`}
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        {formatRoleLabel(doc.access_role)}
                      </p>
                      <p className="mt-1 text-xs font-mono tabular-nums text-slate-400">
                        {formatDate(doc.updated_at)}
                      </p>
                    </button>

                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenDocument(doc.id)}
                        className="text-xs font-medium text-blue-700 hover:text-blue-800"
                      >
                        {doc.access_role === 'viewer'
                          ? 'View document'
                          : doc.access_role === 'commenter'
                            ? 'View & comment'
                            : 'Open editor'}
                      </button>
                      {(isOwner || doc.can_invite) && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setShareTarget(doc)}
                            aria-label={`Share ${doc.title}`}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                          >
                            <Share2 className="h-3.5 w-3.5" />
                          </button>
                          {isOwner && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(doc)}
                              aria-label={`Delete ${doc.title}`}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </main>
      </div>

      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={handleImported}
      />

      {shareTarget && (
        <ShareModal
          open={true}
          documentId={shareTarget.id}
          documentTitle={shareTarget.title}
          onClose={() => setShareTarget(null)}
          onShareCountChanged={(count) => {
            setDocuments((prev) =>
              prev.map((d) => (d.id === shareTarget.id ? { ...d, share_count: count } : d))
            );
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete document?"
        description={
          deleteTarget
            ? `"${deleteTarget.title}" and its sharing permissions will be permanently deleted. This action cannot be undone.`
            : ''
        }
        confirmLabel="Delete document"
        destructive
        busy={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
