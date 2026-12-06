import {
  Check,
  CornerDownRight,
  MessageSquare,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError, api } from '../lib/api';
import type { CommentItem } from '../types';

interface CommentsPanelProps {
  documentId: string;
  currentUserId: string;
  isOwner: boolean;
  canEdit: boolean;
  canComment: boolean;
  comments: CommentItem[];
  loading: boolean;
  onCaptureSelection: () => string;
  onCommentsChanged: () => Promise<void>;
  onTypingActivity?: (active: boolean) => void;
  onClose: () => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function CommentsPanel({
  documentId,
  currentUserId,
  isOwner,
  canEdit,
  canComment,
  comments,
  loading,
  onCaptureSelection,
  onCommentsChanged,
  onTypingActivity,
  onClose,
  onNotify,
}: CommentsPanelProps) {
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [quoteText, setQuoteText] = useState('');
  const [body, setBody] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const rootThreads = comments.filter((c) => !c.parent_id);
  const repliesByParent = new Map<string, CommentItem[]>();
  for (const c of comments) {
    if (c.parent_id) {
      const list = repliesByParent.get(c.parent_id) || [];
      list.push(c);
      repliesByParent.set(c.parent_id, list);
    }
  }

  const visibleThreads =
    filter === 'open' ? rootThreads.filter((c) => c.status === 'open') : rootThreads;

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!canComment) return;

    const trimmedBody = body.trim();
    if (!trimmedBody) {
      onNotify('error', 'Enter a comment before posting.');
      return;
    }

    setSubmitting(true);
    try {
      await api.comments.create(documentId, {
        quote_text: quoteText.trim() || null,
        body: trimmedBody,
      });
      setBody('');
      setQuoteText('');
      onTypingActivity?.(false);
      await onCommentsChanged();
      onNotify('success', 'Comment posted.');
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to post comment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReply = async (e: FormEvent, parentId: string) => {
    e.preventDefault();
    const trimmed = replyBody.trim();
    if (!trimmed) return;
    setBusyId(parentId);
    try {
      await api.comments.create(documentId, {
        parent_id: parentId,
        body: trimmed,
      });
      setReplyBody('');
      setReplyingToId(null);
      await onCommentsChanged();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to send reply.');
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveToggle = async (item: CommentItem) => {
    const nextStatus = item.status === 'open' ? 'resolved' : 'open';
    setBusyId(item.id);
    try {
      await api.comments.updateStatus(documentId, item.id, nextStatus);
      await onCommentsChanged();
      onNotify('success', nextStatus === 'resolved' ? 'Thread resolved.' : 'Thread reopened.');
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to update comment.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (commentId: string) => {
    setBusyId(commentId);
    try {
      await api.comments.remove(documentId, commentId);
      await onCommentsChanged();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to delete comment.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <aside aria-label="Document comments" className="w-80 lg:w-96 shrink-0">
      <div className="sticky top-28 rounded-xl border border-slate-200 bg-white flex flex-col max-h-[calc(100vh-8.5rem)]">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-slate-500" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-slate-900">Comments</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Close comments panel"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2 text-xs">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setFilter('open')}
              className={`font-medium transition-colors ${
                filter === 'open' ? 'text-blue-700' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              Open ({rootThreads.filter((c) => c.status === 'open').length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`font-medium transition-colors ${
                filter === 'all' ? 'text-blue-700' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              All ({rootThreads.length})
            </button>
          </div>
        </div>

        {canComment && (
          <form onSubmit={handleCreate} className="border-b border-slate-100 p-4 space-y-2.5">
            {quoteText && (
              <div className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                <span className="truncate italic">&ldquo;{quoteText}&rdquo;</span>
                <button
                  type="button"
                  onClick={() => setQuoteText('')}
                  className="text-slate-400 hover:text-slate-700 shrink-0"
                  aria-label="Clear quoted text"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            <textarea
              rows={2}
              value={body}
              onFocus={() => onTypingActivity?.(true)}
              onBlur={() => onTypingActivity?.(false)}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write a comment..."
              aria-label="Comment text"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none resize-none"
            />

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  const sel = onCaptureSelection();
                  if (sel) {
                    setQuoteText(sel);
                  } else {
                    onNotify('info', 'Select text in the document first to quote it.');
                  }
                }}
                className="text-[11px] font-medium text-slate-500 hover:text-slate-800"
              >
                Quote selection
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <Send className="h-3 w-3" aria-hidden="true" />
                {submitting ? 'Posting...' : 'Comment'}
              </button>
            </div>
          </form>
        )}

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {loading ? (
            <div className="space-y-2.5">
              <div className="h-16 rounded-lg bg-slate-100 animate-pulse" />
              <div className="h-16 rounded-lg bg-slate-100 animate-pulse" />
            </div>
          ) : visibleThreads.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              {filter === 'open'
                ? 'No open comments on this document.'
                : 'No comments on this document yet.'}
            </p>
          ) : (
            visibleThreads.map((thread) => {
              const replies = repliesByParent.get(thread.id) || [];
              const isBusy = busyId === thread.id;
              const canDeleteThread = isOwner || thread.author_id === currentUserId;
              const canResolveComment = canEdit || thread.author_id === currentUserId;

              return (
                <div
                  key={thread.id}
                  className={`rounded-lg border p-3 space-y-2 ${
                    thread.status === 'open'
                      ? 'border-slate-200 bg-white'
                      : 'border-slate-200 bg-slate-50/70 opacity-85'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {thread.author_name}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {formatShortTime(thread.created_at)}
                        {thread.status === 'resolved' && (
                          <>
                            {' · '}
                            <span className="text-slate-600 font-medium">resolved</span>
                          </>
                        )}
                      </p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {canResolveComment && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleResolveToggle(thread)}
                          title={thread.status === 'open' ? 'Resolve comment' : 'Reopen comment'}
                          aria-label={thread.status === 'open' ? 'Resolve comment' : 'Reopen comment'}
                          className="rounded p-1 text-slate-400 hover:bg-emerald-50 hover:text-emerald-700"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {canDeleteThread && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(thread.id)}
                          title="Delete comment"
                          aria-label="Delete comment"
                          className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {thread.quote_text && (
                    <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                      <span className="italic">&ldquo;{thread.quote_text}&rdquo;</span>
                    </div>
                  )}

                  <p className="text-xs text-slate-800 whitespace-pre-wrap leading-relaxed">
                    {thread.body}
                  </p>

                  {replies.length > 0 && (
                    <div className="mt-2 border-t border-slate-100 pt-2 space-y-2 pl-2">
                      {replies.map((reply) => (
                        <div key={reply.id} className="text-xs space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-slate-800">{reply.author_name}</span>
                            <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                              {formatShortTime(reply.created_at)}
                            </span>
                          </div>
                          <p className="text-slate-700 whitespace-pre-wrap">{reply.body}</p>
                        </div>
                      ))}
                    </div>
                  )}

                  {canComment && (
                    <div className="pt-1">
                      {replyingToId === thread.id ? (
                        <form
                          onSubmit={(e) => void handleReply(e, thread.id)}
                          className="flex items-center gap-1.5"
                        >
                          <input
                            type="text"
                            value={replyBody}
                            onChange={(e) => setReplyBody(e.target.value)}
                            placeholder="Write a reply..."
                            autoFocus
                            className="flex-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs focus:border-blue-600 focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={isBusy}
                            className="rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700"
                          >
                            Reply
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingToId(null);
                              setReplyBody('');
                            }}
                            className="text-slate-400 hover:text-slate-600 p-1"
                            aria-label="Cancel reply"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setReplyingToId(thread.id);
                            setReplyBody('');
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800"
                        >
                          <CornerDownRight className="h-3 w-3" aria-hidden="true" />
                          Reply
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
}
