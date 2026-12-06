import { AlertCircle, CheckCircle2, Trash2, UserPlus, Users, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '../lib/api';
import type { ShareItem, SharePermission } from '../types';

interface ShareModalProps {
  open: boolean;
  documentId: string;
  documentTitle: string;
  onClose: () => void;
  onShareCountChanged?: (count: number) => void;
}

export function ShareModal({
  open,
  documentId,
  documentTitle,
  onClose,
  onShareCountChanged,
}: ShareModalProps) {
  const [owner, setOwner] = useState<{ id: string; name: string; email: string } | null>(null);
  const [canManageShares, setCanManageShares] = useState(true);
  const [shares, setShares] = useState<ShareItem[]>([]);
  const [loading, setLoading] = useState(false);

  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePermission, setInvitePermission] = useState<SharePermission>('editor');
  const [inviteCanExport, setInviteCanExport] = useState(true);
  const [inviteCanInvite, setInviteCanInvite] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [updatingShareId, setUpdatingShareId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setError(null);
      setSuccess(null);
      setInviteEmail('');
      setInviteCanExport(true);
      setInviteCanInvite(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    api.shares
      .list(documentId)
      .then((res) => {
        if (cancelled) return;
        setOwner(res.owner);
        setCanManageShares(res.can_manage_shares);
        setShares(res.shares);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : 'Unable to load sharing settings.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, documentId, onClose]);

  if (!open) return null;

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    const email = inviteEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError('Enter a valid email address to invite a collaborator.');
      setSuccess(null);
      return;
    }

    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const res = await api.shares.invite(documentId, email, invitePermission, {
        can_export: inviteCanExport,
        can_invite: canManageShares && invitePermission === 'editor' ? inviteCanInvite : false,
      });
      const nextShares = [...shares, res.share];
      setShares(nextShares);
      setInviteEmail('');
      setInviteCanInvite(false);
      setSuccess(`Shared with ${res.share.user_name} as ${res.share.permission}.`);
      onShareCountChanged?.(nextShares.length);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to share document.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSharePatch = async (
    share: ShareItem,
    patch: { permission?: SharePermission; can_export?: boolean; can_invite?: boolean },
    successLabel: string
  ) => {
    setError(null);
    setSuccess(null);
    setUpdatingShareId(share.id);
    try {
      const res = await api.shares.update(documentId, share.id, patch);
      setShares((prev) => prev.map((item) => (item.id === share.id ? res.share : item)));
      setSuccess(successLabel);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update collaborator role.');
    } finally {
      setUpdatingShareId(null);
    }
  };

  const handleRevoke = async (share: ShareItem) => {
    setError(null);
    setSuccess(null);
    setUpdatingShareId(share.id);
    try {
      await api.shares.remove(documentId, share.id);
      const nextShares = shares.filter((item) => item.id !== share.id);
      setShares(nextShares);
      setSuccess(`Removed access for ${share.user_name}.`);
      onShareCountChanged?.(nextShares.length);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to revoke access.');
    } finally {
      setUpdatingShareId(null);
    }
  };

  const formatRoleName = (role: SharePermission) => {
    if (role === 'editor') return 'Editor';
    if (role === 'commenter') return 'Commenter';
    return 'Viewer';
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-modal-title"
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="share-modal-title" className="text-lg font-semibold text-slate-900 truncate">
              Share &ldquo;{documentTitle}&rdquo;
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Assign Viewer, Commenter, or Editor roles with granular export and invite controls.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-2 focus-visible:outline-blue-600 shrink-0"
            aria-label="Close sharing dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleInvite} noValidate className="mt-5 space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <label htmlFor="share-email-input" className="sr-only">
              Collaborator email
            </label>
            <input
              id="share-email-input"
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="Enter user email (e.g. marcus@ajaia.dev)"
              className="flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
            <label htmlFor="share-role-select" className="sr-only">
              Permission level
            </label>
            <select
              id="share-role-select"
              value={invitePermission}
              onChange={(e) => {
                const next = e.target.value as SharePermission;
                setInvitePermission(next);
                if (next !== 'editor') setInviteCanInvite(false);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            >
              <option value="editor">Editor</option>
              <option value="commenter">Commenter</option>
              <option value="viewer">Viewer</option>
            </select>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              {submitting ? 'Sharing...' : 'Invite'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={inviteCanExport}
                onChange={(e) => setInviteCanExport(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
              />
              <span>Allow PDF/Markdown export & downloads</span>
            </label>

            {canManageShares && invitePermission === 'editor' && (
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={inviteCanInvite}
                  onChange={(e) => setInviteCanInvite(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Allow inviting collaborators</span>
              </label>
            )}
          </div>
        </form>

        {error && (
          <div
            role="alert"
            className="mt-3.5 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800"
          >
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-red-600" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div
            role="status"
            className="mt-3.5 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800"
          >
            <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-emerald-600" aria-hidden="true" />
            <span>{success}</span>
          </div>
        )}

        <div className="mt-5 border-t border-slate-200 pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-700">People with access</h3>
            {!canManageShares && (
              <span className="text-[11px] text-slate-500">
                Owner controls role edits & removals
              </span>
            )}
          </div>

          {loading ? (
            <div className="mt-3 space-y-2.5">
              <div className="h-11 rounded-lg bg-slate-100 animate-pulse" />
              <div className="h-11 rounded-lg bg-slate-100 animate-pulse" />
            </div>
          ) : (
            <div className="mt-2.5 divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {owner && (
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{owner.name}</p>
                    <p className="text-xs text-slate-500 truncate">{owner.email}</p>
                  </div>
                  <span className="text-xs font-medium text-slate-600 shrink-0">Owner</span>
                </div>
              )}

              {shares.length === 0 ? (
                <div className="py-5 text-center text-sm text-slate-500 flex flex-col items-center gap-1.5">
                  <Users className="h-5 w-5 text-slate-400" aria-hidden="true" />
                  <span>No collaborators yet. Invite a registered user by email above.</span>
                </div>
              ) : (
                shares.map((share) => {
                  const isUpdating = updatingShareId === share.id;
                  return (
                    <div key={share.id} className="py-3 space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 truncate">
                            {share.user_name}
                          </p>
                          <p className="text-xs text-slate-500 truncate">
                            {share.user_email}
                            {!canManageShares && (
                              <>
                                {' · '}
                                {formatRoleName(share.permission)}
                                {share.can_export ? ' · Export allowed' : ' · Export restricted'}
                              </>
                            )}
                          </p>
                        </div>

                        {canManageShares ? (
                          <div className="flex items-center gap-2 shrink-0">
                            <select
                              aria-label={`Permission for ${share.user_name}`}
                              value={share.permission}
                              disabled={isUpdating}
                              onChange={(e) => {
                                const nextPerm = e.target.value as SharePermission;
                                void handleSharePatch(
                                  share,
                                  {
                                    permission: nextPerm,
                                    can_invite: nextPerm === 'editor' ? share.can_invite : false,
                                  },
                                  `Updated ${share.user_name} to ${formatRoleName(nextPerm)}.`
                                );
                              }}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-blue-600 focus:outline-none disabled:opacity-50"
                            >
                              <option value="editor">Editor</option>
                              <option value="commenter">Commenter</option>
                              <option value="viewer">Viewer</option>
                            </select>
                            <button
                              type="button"
                              disabled={isUpdating}
                              onClick={() => void handleRevoke(share)}
                              aria-label={`Remove ${share.user_name}`}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs font-medium text-slate-600 shrink-0">
                            {formatRoleName(share.permission)}
                          </span>
                        )}
                      </div>

                      {canManageShares && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={share.can_export}
                              disabled={isUpdating}
                              onChange={(e) =>
                                void handleSharePatch(
                                  share,
                                  { can_export: e.target.checked },
                                  `${e.target.checked ? 'Enabled' : 'Disabled'} exports for ${share.user_name}.`
                                )
                              }
                              className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600 disabled:opacity-50"
                            />
                            <span>Can export</span>
                          </label>

                          {share.permission === 'editor' && (
                            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={share.can_invite}
                                disabled={isUpdating}
                                onChange={(e) =>
                                  void handleSharePatch(
                                    share,
                                    { can_invite: e.target.checked },
                                    `${e.target.checked ? 'Granted' : 'Removed'} invite rights for ${share.user_name}.`
                                  )
                                }
                                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600 disabled:opacity-50"
                              />
                              <span>Can invite collaborators</span>
                            </label>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end border-t border-slate-100 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
