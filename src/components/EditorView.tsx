import Placeholder from '@tiptap/extension-placeholder';
import { EditorContent, useEditor } from '@tiptap/react';
import {
  AlertCircle,
  ArrowLeft,
  Bold,
  Check,
  ChevronDown,
  Columns3,
  Download,
  Eye,
  FileDown,
  Heading1,
  Heading2,
  Heading3,
  History,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  MessageSquare,
  Paperclip,
  Pilcrow,
  Redo2,
  RefreshCw,
  Rows3,
  Share2,
  Square,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { buildBaseExtensions } from '../../shared/tiptapExtensions';
import { ApiError, api } from '../lib/api';
import type {
  ActiveCollaborator,
  AttachmentItem,
  CommentItem,
  DocumentDetail,
  DocumentRole,
  DocumentVersionSummary,
  PresenceStatus,
  User,
} from '../types';
import { CommentsPanel } from './CommentsPanel';
import { ConfirmDialog } from './ConfirmDialog';
import { ShareModal } from './ShareModal';
import { VersionHistoryPanel } from './VersionHistoryPanel';

interface EditorViewProps {
  documentId: string;
  currentUser: User;
  onBack: () => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}

type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';
type RightDrawer = 'none' | 'comments' | 'history' | 'files';

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function EditorView({ documentId, currentUser, onBack, onNotify }: EditorViewProps) {
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  const [shareOpen, setShareOpen] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);

  // Export dropdown state
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'pdf' | 'md' | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  // Link popover state
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');

  // Right-hand drawer state
  const [activeDrawer, setActiveDrawer] = useState<RightDrawer>('none');

  // Attachments state
  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(false);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);

  // Comments state
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);

  // Version history state
  const [versions, setVersions] = useState<DocumentVersionSummary[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);

  // Real-time collaboration presence state
  const [activeCollaborators, setActiveCollaborators] = useState<ActiveCollaborator[]>([]);
  const [remoteSyncNotice, setRemoteSyncNotice] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const idleActivityTimerRef = useRef<number | null>(null);

  // Concurrency & stale-request prevention refs
  const editRevisionRef = useRef(0);
  const persistedRevisionRef = useRef(0);
  const latestTitleRef = useRef('');
  const latestContentRef = useRef<Record<string, unknown> | null>(null);
  const serverRevisionRef = useRef(1);
  const docRoleRef = useRef<DocumentRole>('viewer');
  const serverTitleRef = useRef('');
  const debounceTimerRef = useRef<number | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const suppressUpdateRef = useRef(false);

  // Force toolbar re-render on editor selection/transaction changes
  const [, setToolbarTick] = useState(0);

  const sendPresenceActivity = useCallback((status: PresenceStatus) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'activity', status }));
    }
  }, []);

  const bumpEditingActivity = useCallback(() => {
    sendPresenceActivity('editing');
    if (idleActivityTimerRef.current !== null) {
      window.clearTimeout(idleActivityTimerRef.current);
    }
    idleActivityTimerRef.current = window.setTimeout(() => {
      sendPresenceActivity('viewing');
    }, 3500);
  }, [sendPresenceActivity]);

  const editor = useEditor({
    extensions: [
      ...buildBaseExtensions({ resizableTables: true }),
      Placeholder.configure({
        placeholder: 'Start writing your document...',
      }),
    ],
    editable: false,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    onSelectionUpdate: () => {
      setToolbarTick((t) => t + 1);
    },
    onTransaction: () => {
      setToolbarTick((t) => t + 1);
    },
    onUpdate: ({ editor: instance }) => {
      if (suppressUpdateRef.current) return;
      if (docRoleRef.current !== 'owner' && docRoleRef.current !== 'editor') return;

      latestContentRef.current = instance.getJSON() as Record<string, unknown>;
      editRevisionRef.current += 1;
      setSaveStatus('dirty');
      setSaveErrorMessage(null);
      bumpEditingActivity();
      scheduleAutosave();
    },
  });

  const persistNow = useCallback(async () => {
    if (docRoleRef.current !== 'owner' && docRoleRef.current !== 'editor') return;
    if (editRevisionRef.current === persistedRevisionRef.current) return;

    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const targetRevision = editRevisionRef.current;
    const payload: {
      title?: string;
      content_json?: Record<string, unknown>;
      base_revision: number;
    } = {
      base_revision: serverRevisionRef.current,
    };

    if (docRoleRef.current === 'owner') {
      const candidateTitle = latestTitleRef.current.trim() || 'Untitled Document';
      if (candidateTitle !== serverTitleRef.current) {
        payload.title = candidateTitle;
      }
    }
    if (latestContentRef.current) {
      payload.content_json = latestContentRef.current;
    }

    if (payload.title === undefined && payload.content_json === undefined) {
      persistedRevisionRef.current = targetRevision;
      setSaveStatus('saved');
      return;
    }

    setSaveStatus('saving');
    setSaveErrorMessage(null);

    try {
      const res = await api.documents.update(documentId, payload, controller.signal);
      if (controller.signal.aborted) return;

      serverRevisionRef.current = res.document.revision;
      serverTitleRef.current = res.document.title;
      persistedRevisionRef.current = Math.max(persistedRevisionRef.current, targetRevision);
      setDoc(res.document);
      setLastSavedAt(res.document.updated_at);

      if (editRevisionRef.current === targetRevision) {
        setSaveStatus('saved');
      } else {
        setSaveStatus('dirty');
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && err.status === 409) {
        setSaveStatus('conflict');
        setSaveErrorMessage(err.message);
      } else {
        setSaveStatus('error');
        setSaveErrorMessage(err instanceof ApiError ? err.message : 'Failed to save changes.');
      }
    }
  }, [documentId]);

  const scheduleAutosave = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      void persistNow();
    }, 650);
  }, [persistNow]);

  const fetchComments = useCallback(async () => {
    setCommentsLoading(true);
    try {
      const res = await api.comments.list(documentId);
      setComments(res.comments);
    } catch {
      // Non-fatal on background refresh
    } finally {
      setCommentsLoading(false);
    }
  }, [documentId]);

  const fetchVersions = useCallback(async () => {
    setVersionsLoading(true);
    try {
      const res = await api.versions.list(documentId);
      setVersions(res.versions);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to load version history.');
    } finally {
      setVersionsLoading(false);
    }
  }, [documentId, onNotify]);

  const loadDocument = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!options.silent) {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const res = await api.documents.get(documentId);
        const loaded = res.document;

        docRoleRef.current = loaded.access_role;
        serverRevisionRef.current = loaded.revision;
        serverTitleRef.current = loaded.title;
        latestTitleRef.current = loaded.title;
        latestContentRef.current = loaded.content_json;
        editRevisionRef.current = 0;
        persistedRevisionRef.current = 0;

        setDoc(loaded);
        setTitle(loaded.title);
        setLastSavedAt(loaded.updated_at);
        setSaveStatus('saved');
        setSaveErrorMessage(null);

        if (editor) {
          suppressUpdateRef.current = true;
          editor.setEditable(loaded.capabilities.can_edit);
          editor.commands.setContent(loaded.content_json, { emitUpdate: false });
          suppressUpdateRef.current = false;
        }
      } catch (err) {
        if (!options.silent) {
          setLoadError(err instanceof ApiError ? err.message : 'Could not load document.');
        }
      } finally {
        if (!options.silent) {
          setLoading(false);
        }
      }
    },
    [documentId, editor]
  );

  useEffect(() => {
    if (!editor) return;
    void loadDocument();
    void fetchComments();
  }, [editor, loadDocument, fetchComments]);

  // Real-time WebSocket connection for presence & live document updates
  useEffect(() => {
    let active = true;
    let reconnectTimer: number | null = null;
    let attempt = 0;
    let stopped = false;

    const connect = () => {
      if (!active || stopped) return;
      const apiBase = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
      const url = apiBase
        ? `${apiBase.replace(/^http/, 'ws')}/ws/collab?documentId=${encodeURIComponent(documentId)}`
        : (() => {
            const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            return `${wsProto}//${window.location.host}/ws/collab?documentId=${encodeURIComponent(documentId)}`;
          })();
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
      };

      ws.onmessage = (event) => {
        if (!active) return;
        try {
          const msg = JSON.parse(event.data as string) as {
            type?: string;
            users?: ActiveCollaborator[];
            revision?: number;
            updated_by?: string;
          };

          if (msg.type === 'presence:state' && Array.isArray(msg.users)) {
            setActiveCollaborators(msg.users);
          } else if (msg.type === 'comments:changed') {
            void fetchComments();
          } else if (msg.type === 'access:updated') {
            void loadDocument({ silent: true });
          } else if (msg.type === 'access:revoked') {
            stopped = true;
            onNotify('error', 'Your access to this document was revoked.');
            onBack();
          } else if (msg.type === 'document:updated') {
            const hasLocalUnsaved = editRevisionRef.current !== persistedRevisionRef.current;
            if (hasLocalUnsaved) {
              setSaveStatus('conflict');
              setSaveErrorMessage(
                `${msg.updated_by || 'A collaborator'} updated this document. Reload to view the latest revision.`
              );
            } else {
              void loadDocument({ silent: true });
              setRemoteSyncNotice(
                `Synced changes from ${msg.updated_by || 'collaborator'} (Rev ${msg.revision ?? ''})`
              );
              window.setTimeout(() => {
                setRemoteSyncNotice(null);
              }, 4000);
            }
          }
        } catch {
          // Ignore malformed server payload
        }
      };

      ws.onclose = (ev) => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (!active || stopped || ev.code === 4003) return;
        const delay = Math.min(10000, 1000 * Math.pow(2, attempt));
        attempt += 1;
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      active = false;
      stopped = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (idleActivityTimerRef.current !== null) window.clearTimeout(idleActivityTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [documentId, fetchComments, loadDocument, onBack, onNotify]);

  // Close export dropdown on outside click
  useEffect(() => {
    if (!exportMenuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClick);
    return () => window.removeEventListener('mousedown', handleClick);
  }, [exportMenuOpen]);

  // Cleanup pending timers and requests on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  // Warn on browser unload when unsaved changes exist
  useEffect(() => {
    const canEdit = docRoleRef.current === 'owner' || docRoleRef.current === 'editor';
    const hasUnsaved =
      canEdit &&
      (saveStatus === 'dirty' ||
        saveStatus === 'saving' ||
        saveStatus === 'error' ||
        saveStatus === 'conflict');

    if (!hasUnsaved) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [saveStatus]);

  // Ctrl/Cmd + S shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void persistNow();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [persistNow]);

  const handleTitleChange = (nextValue: string) => {
    if (!doc || !doc.capabilities.can_rename) return;
    setTitle(nextValue);
    latestTitleRef.current = nextValue;
    editRevisionRef.current += 1;
    setSaveStatus('dirty');
    setSaveErrorMessage(null);
    bumpEditingActivity();
    scheduleAutosave();
  };

  const handleBackClick = () => {
    const hasUnsaved =
      doc &&
      doc.capabilities.can_edit &&
      (editRevisionRef.current !== persistedRevisionRef.current ||
        saveStatus === 'saving' ||
        saveStatus === 'error' ||
        saveStatus === 'conflict');

    if (hasUnsaved) {
      setLeaveConfirmOpen(true);
      return;
    }
    onBack();
  };

  const captureSelectedText = useCallback((): string => {
    if (!editor) return '';
    const { from, to } = editor.state.selection;
    if (from === to) return '';
    return editor.state.doc.textBetween(from, to, ' ').trim().slice(0, 500);
  }, [editor]);

  const toggleDrawer = async (target: Exclude<RightDrawer, 'none'>) => {
    if (activeDrawer === target) {
      setActiveDrawer('none');
      return;
    }
    setActiveDrawer(target);

    if (target === 'comments') {
      void fetchComments();
    } else if (target === 'history') {
      void fetchVersions();
    } else if (target === 'files') {
      setAttachmentsLoading(true);
      try {
        const res = await api.documents.listAttachments(documentId);
        setAttachments(res.attachments);
      } catch (err) {
        onNotify('error', err instanceof ApiError ? err.message : 'Failed to load attachments.');
      } finally {
        setAttachmentsLoading(false);
      }
    }
  };

  const handleExport = async (format: 'pdf' | 'md') => {
    if (!doc) return;
    setExportMenuOpen(false);
    setExportingFormat(format);
    try {
      const filename = await api.documents.exportDocument(documentId, format, doc.title);
      onNotify('success', `Exported "${filename}".`);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to export document.');
    } finally {
      setExportingFormat(null);
    }
  };

  const handleUploadAttachment = async (file: File | undefined) => {
    if (!file) return;
    setUploadingAttachment(true);
    try {
      const res = await api.documents.uploadAttachment(documentId, file);
      setAttachments((prev) => [res.attachment, ...prev]);
      onNotify('success', `Attached "${res.attachment.original_filename}".`);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Attachment upload failed.');
    } finally {
      setUploadingAttachment(false);
      if (attachmentInputRef.current) {
        attachmentInputRef.current.value = '';
      }
    }
  };

  const openLinkEditor = () => {
    if (!editor) return;
    const currentHref = (editor.getAttributes('link').href as string | undefined) || '';
    setLinkUrl(currentHref);
    setLinkPopoverOpen(true);
  };

  const applyLink = (e: FormEvent) => {
    e.preventDefault();
    if (!editor) return;
    const trimmed = linkUrl.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setLinkPopoverOpen(false);
      return;
    }
    const normalized =
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('mailto:')
        ? trimmed
        : `https://${trimmed}`;

    editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run();
    setLinkPopoverOpen(false);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <header className="h-16 border-b border-slate-200 bg-white px-6 flex items-center justify-between">
          <div className="h-5 w-48 rounded bg-slate-200 animate-pulse" />
          <div className="h-8 w-28 rounded-lg bg-slate-100 animate-pulse" />
        </header>
        <main className="flex-1 py-10 px-4">
          <div className="mx-auto max-w-[816px] min-h-[600px] rounded-xl border border-slate-200 bg-white p-12 space-y-4 animate-pulse">
            <div className="h-8 w-2/3 bg-slate-200 rounded" />
            <div className="h-4 w-full bg-slate-100 rounded" />
            <div className="h-4 w-5/6 bg-slate-100 rounded" />
            <div className="h-4 w-4/5 bg-slate-100 rounded" />
          </div>
        </main>
      </div>
    );
  }

  if (loadError || !doc) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-8 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-red-50 text-red-600">
            <AlertCircle className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-lg font-semibold text-slate-900">Unable to open document</h1>
          <p className="mt-2 text-sm text-slate-600">{loadError || 'Document not found.'}</p>
          <div className="mt-6 flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={onBack}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Back to Dashboard
            </button>
            <button
              type="button"
              onClick={() => void loadDocument()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isOwner = doc.access_role === 'owner';
  const isCommenter = doc.access_role === 'commenter';
  const isViewer = doc.access_role === 'viewer';
  const canEdit = doc.capabilities.can_edit;
  const canComment = doc.capabilities.can_comment;
  const canExport = doc.capabilities.can_export;
  const canInvite = doc.capabilities.can_invite;

  const openThreadCount = comments.filter((c) => !c.parent_id && c.status === 'open').length;
  const otherCollaborators = activeCollaborators.filter((u) => u.userId !== currentUser.id);
  const activeEditorCollab = otherCollaborators.find((u) => u.status === 'editing');
  const activeCommenterCollab = otherCollaborators.find((u) => u.status === 'commenting');

  const toolbarButtonClass = (active = false) =>
    `inline-flex items-center justify-center h-8 min-w-8 px-2 rounded-md text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-40 disabled:pointer-events-none ${
      active
        ? 'bg-blue-50 text-blue-700'
        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    }`;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top workspace bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-7xl px-3 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={handleBackClick}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Documents</span>
            </button>

            <div className="min-w-0 flex-1 max-w-md">
              {isOwner ? (
                <input
                  type="text"
                  aria-label="Document title"
                  value={title}
                  onChange={(e) => handleTitleChange(e.target.value)}
                  onBlur={() => {
                    if (!title.trim()) {
                      handleTitleChange('Untitled Document');
                    } else {
                      void persistNow();
                    }
                  }}
                  maxLength={160}
                  className="w-full rounded-lg border border-transparent px-2.5 py-1 text-base font-semibold text-slate-900 hover:border-slate-200 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/15 truncate"
                />
              ) : (
                <div className="px-2">
                  <h1 className="text-base font-semibold text-slate-900 truncate">{doc.title}</h1>
                  <p className="text-xs text-slate-500 truncate">
                    Owner: {doc.owner_name} ·{' '}
                    {isViewer
                      ? 'Viewer (Read-only)'
                      : isCommenter
                        ? 'Commenter'
                        : 'Editor'}
                  </p>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Active collaborators presence */}
            {otherCollaborators.length > 0 && (
              <div
                className="hidden xl:flex items-center gap-2 pr-2 border-r border-slate-200"
                aria-label="Active collaborators"
              >
                <div className="flex -space-x-1.5">
                  {otherCollaborators.slice(0, 4).map((collab) => (
                    <div
                      key={collab.userId}
                      title={`${collab.name} (${collab.role}) — ${collab.status}`}
                      className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-slate-800 text-[11px] font-semibold text-white"
                    >
                      {getInitials(collab.name)}
                    </div>
                  ))}
                </div>
                <span className="text-xs text-slate-600 whitespace-nowrap">
                  {activeEditorCollab
                    ? `${activeEditorCollab.name} is editing`
                    : activeCommenterCollab
                      ? `${activeCommenterCollab.name} is commenting`
                      : `${otherCollaborators.length} ${otherCollaborators.length === 1 ? 'viewer' : 'active'}`}
                </span>
              </div>
            )}

            {/* Save / role status */}
            <div className="hidden sm:flex items-center gap-1.5 text-xs font-medium whitespace-nowrap mr-1" role="status">
              {remoteSyncNotice ? (
                <span className="text-blue-700">{remoteSyncNotice}</span>
              ) : !canEdit ? (
                <span className="inline-flex items-center gap-1.5 text-slate-500">
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{isCommenter ? 'Comment only' : 'View only'}</span>
                </span>
              ) : saveStatus === 'saving' ? (
                <span className="inline-flex items-center gap-1.5 text-slate-600">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" aria-hidden="true" />
                  <span>Saving...</span>
                </span>
              ) : saveStatus === 'dirty' ? (
                <button
                  type="button"
                  onClick={() => void persistNow()}
                  className="text-amber-700 hover:text-amber-800 underline underline-offset-2"
                >
                  Unsaved · Save
                </button>
              ) : saveStatus === 'error' ? (
                <button
                  type="button"
                  onClick={() => void persistNow()}
                  className="inline-flex items-center gap-1.5 text-red-700 hover:text-red-800"
                >
                  <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Retry save</span>
                </button>
              ) : saveStatus === 'conflict' ? (
                <button
                  type="button"
                  onClick={() => void loadDocument()}
                  className="inline-flex items-center gap-1.5 text-red-700 hover:text-red-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Reload latest</span>
                </button>
              ) : (
                <span
                  className="inline-flex items-center gap-1.5 text-slate-600"
                  title={lastSavedAt ? `Last saved ${new Date(lastSavedAt).toLocaleString()}` : undefined}
                >
                  <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                  <span>Saved</span>
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => void toggleDrawer('comments')}
              aria-expanded={activeDrawer === 'comments'}
              aria-label="Toggle comments"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeDrawer === 'comments'
                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              <span className="hidden lg:inline">Comments</span>
              {openThreadCount > 0 && (
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  ({openThreadCount})
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => void toggleDrawer('history')}
              aria-expanded={activeDrawer === 'history'}
              aria-label="Toggle version history"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeDrawer === 'history'
                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <History className="h-4 w-4" aria-hidden="true" />
              <span className="hidden xl:inline">History</span>
            </button>

            <div className="relative" ref={exportMenuRef}>
              <button
                type="button"
                disabled={!canExport || exportingFormat !== null}
                onClick={() => setExportMenuOpen((prev) => !prev)}
                aria-expanded={exportMenuOpen}
                aria-haspopup="menu"
                title={canExport ? 'Export document' : 'Export is disabled for your access level'}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                <FileDown className="h-4 w-4 text-slate-500" aria-hidden="true" />
                <span className="hidden lg:inline">
                  {exportingFormat ? `Exporting ${exportingFormat.toUpperCase()}...` : 'Export'}
                </span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              </button>

              {exportMenuOpen && canExport && (
                <div
                  role="menu"
                  className="absolute right-0 mt-1.5 w-48 rounded-lg border border-slate-200 bg-white py-1 shadow-lg z-40"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleExport('pdf')}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center justify-between"
                  >
                    <span>Export as PDF</span>
                    <span className="font-mono text-[11px] text-slate-400">.pdf</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleExport('md')}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center justify-between"
                  >
                    <span>Export as Markdown</span>
                    <span className="font-mono text-[11px] text-slate-400">.md</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => void toggleDrawer('files')}
              aria-expanded={activeDrawer === 'files'}
              aria-label="Toggle document files"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeDrawer === 'files'
                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Paperclip className="h-4 w-4" aria-hidden="true" />
              <span className="hidden xl:inline">Files</span>
            </button>

            {canInvite && (
              <button
                type="button"
                onClick={() => setShareOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0"
              >
                <Share2 className="h-4 w-4" aria-hidden="true" />
                <span>Share</span>
              </button>
            )}
          </div>
        </div>

        {/* Formatting toolbar */}
        {canEdit ? (
          <div className="border-t border-slate-100 bg-slate-50/80">
            <div className="mx-auto max-w-7xl px-3 sm:px-6 py-1.5 flex items-center gap-1 overflow-x-auto">
              <button
                type="button"
                onClick={() => editor?.chain().focus().undo().run()}
                disabled={!editor?.can().undo()}
                aria-label="Undo"
                title="Undo (Ctrl/Cmd+Z)"
                className={toolbarButtonClass(false)}
              >
                <Undo2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => editor?.chain().focus().redo().run()}
                disabled={!editor?.can().redo()}
                aria-label="Redo"
                title="Redo (Ctrl/Cmd+Shift+Z)"
                className={toolbarButtonClass(false)}
              >
                <Redo2 className="h-4 w-4" />
              </button>

              <div className="mx-1.5 h-5 w-px bg-slate-200 shrink-0" aria-hidden="true" />

              <button
                type="button"
                onClick={() => editor?.chain().focus().setParagraph().run()}
                aria-label="Paragraph"
                aria-pressed={editor?.isActive('paragraph')}
                title="Normal paragraph"
                className={toolbarButtonClass(editor?.isActive('paragraph'))}
              >
                <Pilcrow className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
                aria-label="Heading 1"
                aria-pressed={editor?.isActive('heading', { level: 1 })}
                title="Heading 1"
                className={toolbarButtonClass(editor?.isActive('heading', { level: 1 }))}
              >
                <Heading1 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
                aria-label="Heading 2"
                aria-pressed={editor?.isActive('heading', { level: 2 })}
                title="Heading 2"
                className={toolbarButtonClass(editor?.isActive('heading', { level: 2 }))}
              >
                <Heading2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
                aria-label="Heading 3"
                aria-pressed={editor?.isActive('heading', { level: 3 })}
                title="Heading 3"
                className={toolbarButtonClass(editor?.isActive('heading', { level: 3 }))}
              >
                <Heading3 className="h-4 w-4" />
              </button>

              <div className="mx-1.5 h-5 w-px bg-slate-200 shrink-0" aria-hidden="true" />

              <button
                type="button"
                onClick={() => editor?.chain().focus().toggleBold().run()}
                aria-label="Bold"
                aria-pressed={editor?.isActive('bold')}
                title="Bold (Ctrl/Cmd+B)"
                className={toolbarButtonClass(editor?.isActive('bold'))}
              >
                <Bold className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => editor?.chain().focus().toggleItalic().run()}
                aria-label="Italic"
                aria-pressed={editor?.isActive('italic')}
                title="Italic (Ctrl/Cmd+I)"
                className={toolbarButtonClass(editor?.isActive('italic'))}
              >
                <Italic className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => editor?.chain().focus().toggleUnderline().run()}
                aria-label="Underline"
                aria-pressed={editor?.isActive('underline')}
                title="Underline (Ctrl/Cmd+U)"
                className={toolbarButtonClass(editor?.isActive('underline'))}
              >
                <UnderlineIcon className="h-4 w-4" />
              </button>

              <div className="mx-1.5 h-5 w-px bg-slate-200 shrink-0" aria-hidden="true" />

              <button
                type="button"
                onClick={() => editor?.chain().focus().toggleBulletList().run()}
                aria-label="Bullet list"
                aria-pressed={editor?.isActive('bulletList')}
                title="Bullet list"
                className={toolbarButtonClass(editor?.isActive('bulletList'))}
              >
                <List className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => editor?.chain().focus().toggleOrderedList().run()}
                aria-label="Numbered list"
                aria-pressed={editor?.isActive('orderedList')}
                title="Numbered list"
                className={toolbarButtonClass(editor?.isActive('orderedList'))}
              >
                <ListOrdered className="h-4 w-4" />
              </button>

              <div className="mx-1.5 h-5 w-px bg-slate-200 shrink-0" aria-hidden="true" />

              <button
                type="button"
                onClick={openLinkEditor}
                aria-label="Insert or edit link"
                aria-pressed={editor?.isActive('link')}
                title="Add or edit link"
                className={toolbarButtonClass(editor?.isActive('link'))}
              >
                <Link2 className="h-4 w-4" />
              </button>

              <div className="mx-1.5 h-5 w-px bg-slate-200 shrink-0" aria-hidden="true" />

              <button
                type="button"
                onClick={() => editor?.chain().focus().toggleCalloutBox().run()}
                aria-label="Toggle callout box"
                aria-pressed={editor?.isActive('calloutBox')}
                title="Box / Callout container"
                className={toolbarButtonClass(editor?.isActive('calloutBox'))}
              >
                <Square className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() =>
                  editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
                }
                aria-label="Insert table"
                aria-pressed={editor?.isActive('table')}
                title="Insert 3x3 table"
                className={toolbarButtonClass(editor?.isActive('table'))}
              >
                <Table2 className="h-4 w-4" />
              </button>

              {editor?.isActive('table') && (
                <>
                  <button
                    type="button"
                    onClick={() => editor.chain().focus().addRowAfter().run()}
                    aria-label="Add row below"
                    title="Add row below"
                    className={toolbarButtonClass(false)}
                  >
                    <Rows3 className="h-3.5 w-3.5 mr-1" />
                    <span className="text-xs">+Row</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => editor.chain().focus().addColumnAfter().run()}
                    aria-label="Add column after"
                    title="Add column after"
                    className={toolbarButtonClass(false)}
                  >
                    <Columns3 className="h-3.5 w-3.5 mr-1" />
                    <span className="text-xs">+Col</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => editor.chain().focus().deleteTable().run()}
                    aria-label="Delete table"
                    title="Delete table"
                    className="inline-flex items-center justify-center h-8 px-2 rounded-md text-xs font-medium text-red-600 hover:bg-red-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>

            {linkPopoverOpen && (
              <div className="border-t border-slate-200 bg-white px-4 py-2.5">
                <form
                  onSubmit={applyLink}
                  className="mx-auto max-w-2xl flex flex-wrap items-center gap-2"
                >
                  <label htmlFor="editor-link-input" className="text-xs font-medium text-slate-600">
                    Link URL
                  </label>
                  <input
                    id="editor-link-input"
                    type="url"
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    placeholder="https://example.com"
                    autoFocus
                    className="flex-1 min-w-[200px] rounded-md border border-slate-300 px-2.5 py-1 text-sm focus:border-blue-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-md bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700"
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      editor?.chain().focus().extendMarkRange('link').unsetLink().run();
                      setLinkPopoverOpen(false);
                    }}
                    className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    Remove
                  </button>
                  <button
                    type="button"
                    onClick={() => setLinkPopoverOpen(false)}
                    className="rounded-md p-1 text-slate-400 hover:text-slate-600"
                    aria-label="Close link editor"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </form>
              </div>
            )}
          </div>
        ) : (
          <div className="border-t border-slate-200 bg-slate-100/80 px-4 py-2 text-center text-xs font-medium text-slate-600">
            {isCommenter
              ? `Commenter access — you can read and add comments on ${doc.owner_name}'s document.`
              : `Viewer access (read-only) on ${doc.owner_name}'s document.`}
          </div>
        )}
      </header>

      {/* Save error / conflict banner */}
      {saveErrorMessage && (
        <div className="bg-red-50 border-b border-red-200 px-4 py-2.5 text-center text-sm text-red-800 flex items-center justify-center gap-3">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
          <span>{saveErrorMessage}</span>
          {saveStatus === 'conflict' ? (
            <button
              type="button"
              onClick={() => void loadDocument()}
              className="rounded-md bg-red-600 px-3 py-1 text-xs font-medium text-white hover:bg-red-700"
            >
              Reload latest
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void persistNow()}
              className="rounded-md bg-red-600 px-3 py-1 text-xs font-medium text-white hover:bg-red-700"
            >
              Retry save
            </button>
          )}
        </div>
      )}

      <div className="flex-1 flex justify-center px-3 sm:px-6 py-6 sm:py-10 gap-6">
        {/* Centered writing canvas */}
        <main className="w-full max-w-[816px] min-w-0">
          <div className="ajaia-editor rounded-xl border border-slate-200 bg-white shadow-xs px-6 py-8 sm:px-14 sm:py-12 min-h-[680px]">
            <EditorContent editor={editor} />
          </div>
        </main>

        {/* Comments drawer */}
        {activeDrawer === 'comments' && (
          <CommentsPanel
            documentId={documentId}
            currentUserId={currentUser.id}
            isOwner={isOwner}
            canEdit={canEdit}
            canComment={canComment}
            comments={comments}
            loading={commentsLoading}
            onCaptureSelection={captureSelectedText}
            onCommentsChanged={fetchComments}
            onTypingActivity={(typing) => sendPresenceActivity(typing ? 'commenting' : 'viewing')}
            onClose={() => setActiveDrawer('none')}
            onNotify={onNotify}
          />
        )}

        {/* Version history drawer */}
        {activeDrawer === 'history' && (
          <VersionHistoryPanel
            documentId={documentId}
            canEdit={canEdit}
            canRestoreVersions={doc.capabilities.can_restore_versions}
            currentRevision={doc.revision}
            versions={versions}
            loading={versionsLoading}
            onRefreshVersions={fetchVersions}
            onVersionRestored={(restored) => {
              serverRevisionRef.current = restored.revision;
              serverTitleRef.current = restored.title;
              latestTitleRef.current = restored.title;
              latestContentRef.current = restored.content_json;
              editRevisionRef.current = 0;
              persistedRevisionRef.current = 0;
              setTitle(restored.title);
              setLastSavedAt(restored.updated_at);
              setSaveStatus('saved');
              setDoc((prev) =>
                prev
                  ? {
                      ...prev,
                      title: restored.title,
                      revision: restored.revision,
                      content_json: restored.content_json,
                      updated_at: restored.updated_at,
                    }
                  : prev
              );
              if (editor) {
                suppressUpdateRef.current = true;
                editor.commands.setContent(restored.content_json, { emitUpdate: false });
                suppressUpdateRef.current = false;
              }
            }}
            onClose={() => setActiveDrawer('none')}
            onNotify={onNotify}
          />
        )}

        {/* Attachments panel */}
        {activeDrawer === 'files' && (
          <aside aria-label="Document attachments" className="w-80 shrink-0">
            <div className="sticky top-28 rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h2 className="text-sm font-semibold text-slate-900">Document Files</h2>
                <button
                  type="button"
                  onClick={() => setActiveDrawer('none')}
                  className="rounded p-1 text-slate-400 hover:text-slate-600"
                  aria-label="Close files panel"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {canEdit && (
                <div className="mt-3">
                  <input
                    ref={attachmentInputRef}
                    type="file"
                    accept=".txt,.md,.docx,.pdf,.png,.jpg,.jpeg"
                    className="sr-only"
                    onChange={(e) => void handleUploadAttachment(e.target.files?.[0])}
                  />
                  <button
                    type="button"
                    disabled={uploadingAttachment}
                    onClick={() => attachmentInputRef.current?.click()}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    {uploadingAttachment ? 'Uploading...' : 'Attach file (max 5 MB)'}
                  </button>
                </div>
              )}

              <div className="mt-4 space-y-2 max-h-96 overflow-y-auto">
                {attachmentsLoading ? (
                  <div className="h-12 rounded-lg bg-slate-100 animate-pulse" />
                ) : attachments.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">
                    No attached files for this document.
                  </p>
                ) : (
                  attachments.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 truncate">
                          {item.original_filename}
                        </p>
                        <p className="text-[11px] font-mono tabular-nums text-slate-500">
                          {(item.file_size / 1024).toFixed(1)} KB
                        </p>
                      </div>
                      {canExport ? (
                        <a
                          href={`/api/documents/${encodeURIComponent(documentId)}/attachments/${encodeURIComponent(item.id)}`}
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 shrink-0"
                          aria-label={`Download ${item.original_filename}`}
                        >
                          <Download className="h-3.5 w-3.5" />
                        </a>
                      ) : (
                        <span className="text-[11px] text-slate-400 shrink-0">Restricted</span>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </aside>
        )}
      </div>

      {canInvite && (
        <ShareModal
          open={shareOpen}
          documentId={documentId}
          documentTitle={title || doc.title}
          onClose={() => setShareOpen(false)}
        />
      )}

      <ConfirmDialog
        open={leaveConfirmOpen}
        title="Unsaved changes"
        description="Your latest changes have not finished saving yet. Save before returning to the dashboard?"
        confirmLabel="Save & leave"
        cancelLabel="Stay in editor"
        onConfirm={async () => {
          await persistNow();
          setLeaveConfirmOpen(false);
          onBack();
        }}
        onCancel={() => setLeaveConfirmOpen(false)}
      />
    </div>
  );
}
