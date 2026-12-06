import type {
  AttachmentItem,
  CommentItem,
  CommentStatus,
  DocumentDetail,
  DocumentScope,
  DocumentSummary,
  DocumentVersionDetail,
  DocumentVersionSummary,
  ShareItem,
  SharePermission,
  User,
} from '../types';

export class ApiError extends Error {
  status: number;
  data?: Record<string, unknown>;

  constructor(message: string, status: number, data?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

// When the frontend is hosted separately (e.g. Vercel), VITE_API_URL points
// at the backend origin. Empty means same-origin (unified dev/prod server).
const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

function apiUrl(path: string): string {
  return API_BASE ? `${API_BASE}${path}` : path;
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function request<T>(
  url: string,
  options: RequestInit & { suppressUnauthorizedCallback?: boolean } = {}
): Promise<T> {
  const { suppressUnauthorizedCallback, headers, ...rest } = options;
  const mergedHeaders = new Headers(headers);
  mergedHeaders.set('X-Requested-With', 'XMLHttpRequest');

  if (rest.body && !(rest.body instanceof FormData) && !mergedHeaders.has('Content-Type')) {
    mergedHeaders.set('Content-Type', 'application/json');
  }

  const response = await fetch(apiUrl(url), {
    ...rest,
    headers: mergedHeaders,
    credentials: 'include',
  });

  let payload: Record<string, unknown> = {};
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  }

  if (!response.ok) {
    if (response.status === 401 && !suppressUnauthorizedCallback && unauthorizedHandler) {
      unauthorizedHandler();
    }
    const message =
      typeof payload.error === 'string' && payload.error.length > 0
        ? payload.error
        : `Request failed (${response.status})`;
    throw new ApiError(message, response.status, payload);
  }

  return payload as T;
}

export const api = {
  auth: {
    session(): Promise<{ user: User | null }> {
      return request<{ user: User | null }>('/api/auth/session', {
        suppressUnauthorizedCallback: true,
      });
    },
    me(): Promise<{ user: User }> {
      return request<{ user: User }>('/api/auth/me', { suppressUnauthorizedCallback: true });
    },
    login(email: string, password: string): Promise<{ user: User }> {
      return request<{ user: User }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
        suppressUnauthorizedCallback: true,
      });
    },
    register(name: string, email: string, password: string): Promise<{ user: User }> {
      return request<{ user: User }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name, email, password }),
        suppressUnauthorizedCallback: true,
      });
    },
    logout(): Promise<{ ok: boolean }> {
      return request<{ ok: boolean }>('/api/auth/logout', {
        method: 'POST',
        suppressUnauthorizedCallback: true,
      });
    },
  },
  documents: {
    list(scope: DocumentScope, query = ''): Promise<{ documents: DocumentSummary[] }> {
      const params = new URLSearchParams({ scope });
      if (query.trim()) {
        params.set('q', query.trim());
      }
      return request<{ documents: DocumentSummary[] }>(`/api/documents?${params.toString()}`);
    },
    create(title = 'Untitled Document'): Promise<{ document: DocumentDetail }> {
      return request<{ document: DocumentDetail }>('/api/documents', {
        method: 'POST',
        body: JSON.stringify({ title }),
      });
    },
    get(id: string): Promise<{ document: DocumentDetail }> {
      return request<{ document: DocumentDetail }>(`/api/documents/${encodeURIComponent(id)}`);
    },
    update(
      id: string,
      data: { title?: string; content_json?: Record<string, unknown>; base_revision?: number },
      signal?: AbortSignal
    ): Promise<{ document: DocumentDetail }> {
      return request<{ document: DocumentDetail }>(`/api/documents/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
        signal,
      });
    },
    delete(id: string): Promise<{ ok: boolean }> {
      return request<{ ok: boolean }>(`/api/documents/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },
    importFile(file: File): Promise<{ document: DocumentDetail; warnings: string[] }> {
      const formData = new FormData();
      formData.append('file', file);
      return request<{ document: DocumentDetail; warnings: string[] }>('/api/documents/import', {
        method: 'POST',
        body: formData,
      });
    },
    async exportDocument(id: string, format: 'pdf' | 'md', fallbackTitle: string): Promise<string> {
      const response = await fetch(
        apiUrl(`/api/documents/${encodeURIComponent(id)}/export?format=${format}`),
        {
          credentials: 'include',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
        }
      );

      if (!response.ok) {
        if (response.status === 401 && unauthorizedHandler) {
          unauthorizedHandler();
        }
        const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        const message =
          typeof payload.error === 'string' && payload.error.length > 0
            ? payload.error
            : `Export failed (${response.status})`;
        throw new ApiError(message, response.status, payload);
      }

      const disposition = response.headers.get('content-disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/i);
      const filename = match?.[1] || `${fallbackTitle || 'document'}.${format}`;

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      return filename;
    },
    listAttachments(docId: string): Promise<{ attachments: AttachmentItem[] }> {
      return request<{ attachments: AttachmentItem[] }>(
        `/api/documents/${encodeURIComponent(docId)}/attachments`
      );
    },
    uploadAttachment(docId: string, file: File): Promise<{ attachment: AttachmentItem }> {
      const formData = new FormData();
      formData.append('file', file);
      return request<{ attachment: AttachmentItem }>(
        `/api/documents/${encodeURIComponent(docId)}/attachments`,
        {
          method: 'POST',
          body: formData,
        }
      );
    },
  },
  shares: {
    list(docId: string): Promise<{
      owner: { id: string; name: string; email: string };
      can_manage_shares: boolean;
      shares: ShareItem[];
    }> {
      return request<{
        owner: { id: string; name: string; email: string };
        can_manage_shares: boolean;
        shares: ShareItem[];
      }>(`/api/documents/${encodeURIComponent(docId)}/shares`);
    },
    invite(
      docId: string,
      email: string,
      permission: SharePermission,
      options?: { can_export?: boolean; can_invite?: boolean }
    ): Promise<{ share: ShareItem }> {
      return request<{ share: ShareItem }>(`/api/documents/${encodeURIComponent(docId)}/shares`, {
        method: 'POST',
        body: JSON.stringify({
          email,
          permission,
          can_export: options?.can_export,
          can_invite: options?.can_invite,
        }),
      });
    },
    update(
      docId: string,
      shareId: string,
      patch: { permission?: SharePermission; can_export?: boolean; can_invite?: boolean }
    ): Promise<{ share: ShareItem }> {
      return request<{ share: ShareItem }>(
        `/api/documents/${encodeURIComponent(docId)}/shares/${encodeURIComponent(shareId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      );
    },
    remove(docId: string, shareId: string): Promise<{ ok: boolean }> {
      return request<{ ok: boolean }>(
        `/api/documents/${encodeURIComponent(docId)}/shares/${encodeURIComponent(shareId)}`,
        {
          method: 'DELETE',
        }
      );
    },
  },
  comments: {
    list(docId: string): Promise<{ comments: CommentItem[] }> {
      return request<{ comments: CommentItem[] }>(
        `/api/documents/${encodeURIComponent(docId)}/comments`
      );
    },
    create(
      docId: string,
      data: {
        body: string;
        parent_id?: string | null;
        quote_text?: string | null;
      }
    ): Promise<{ comment: CommentItem }> {
      return request<{ comment: CommentItem }>(
        `/api/documents/${encodeURIComponent(docId)}/comments`,
        {
          method: 'POST',
          body: JSON.stringify(data),
        }
      );
    },
    updateStatus(
      docId: string,
      commentId: string,
      status: CommentStatus
    ): Promise<{ comment: CommentItem }> {
      return request<{ comment: CommentItem }>(
        `/api/documents/${encodeURIComponent(docId)}/comments/${encodeURIComponent(commentId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status }),
        }
      );
    },
    remove(docId: string, commentId: string): Promise<{ ok: boolean }> {
      return request<{ ok: boolean }>(
        `/api/documents/${encodeURIComponent(docId)}/comments/${encodeURIComponent(commentId)}`,
        {
          method: 'DELETE',
        }
      );
    },
  },
  versions: {
    list(docId: string): Promise<{ versions: DocumentVersionSummary[] }> {
      return request<{ versions: DocumentVersionSummary[] }>(
        `/api/documents/${encodeURIComponent(docId)}/versions`
      );
    },
    get(docId: string, versionId: string): Promise<{ version: DocumentVersionDetail }> {
      return request<{ version: DocumentVersionDetail }>(
        `/api/documents/${encodeURIComponent(docId)}/versions/${encodeURIComponent(versionId)}`
      );
    },
    createCheckpoint(docId: string, summary: string): Promise<{ version: DocumentVersionSummary }> {
      return request<{ version: DocumentVersionSummary }>(
        `/api/documents/${encodeURIComponent(docId)}/versions`,
        {
          method: 'POST',
          body: JSON.stringify({ summary }),
        }
      );
    },
    restore(
      docId: string,
      versionId: string
    ): Promise<{
      ok: boolean;
      revision: number;
      title: string;
      content_json: Record<string, unknown>;
      updated_at: string;
    }> {
      return request<{
        ok: boolean;
        revision: number;
        title: string;
        content_json: Record<string, unknown>;
        updated_at: string;
      }>(
        `/api/documents/${encodeURIComponent(docId)}/versions/${encodeURIComponent(versionId)}/restore`,
        {
          method: 'POST',
        }
      );
    },
  },
};
