// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthView } from '../../src/components/AuthView';
import { CommentsPanel } from '../../src/components/CommentsPanel';
import { DashboardView } from '../../src/components/DashboardView';
import { ShareModal } from '../../src/components/ShareModal';
import { api } from '../../src/lib/api';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Ajaia Docs Frontend Components', () => {
  it('validates AuthView form inputs and handles login success', async () => {
    const onSuccess = vi.fn();
    const loginSpy = vi.spyOn(api.auth, 'login').mockResolvedValue({
      user: {
        id: 'u1',
        name: 'Alice Chen',
        email: 'alice@ajaia.dev',
        created_at: new Date().toISOString(),
      },
    });

    render(<AuthView onSuccess={onSuccess} />);

    // Submit empty form -> shows validation error
    const submitBtn = screen
      .getAllByRole('button', { name: 'Sign in' })
      .find((el) => el.getAttribute('type') === 'submit')!;
    fireEvent.click(submitBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent(/valid email/i);

    // Fill valid email & password
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'alice@ajaia.dev' },
    });
    fireEvent.change(screen.getByLabelText(/password/i), {
      target: { value: 'Password123!' },
    });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(loginSpy).toHaveBeenCalledWith('alice@ajaia.dev', 'Password123!');
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
  });

  it('renders DashboardView documents, filters by scope, and confirms deletion', async () => {
    const user = {
      id: 'u1',
      name: 'Alice Chen',
      email: 'alice@ajaia.dev',
      created_at: new Date().toISOString(),
    };

    const listSpy = vi.spyOn(api.documents, 'list').mockResolvedValue({
      documents: [
        {
          id: 'doc-1',
          title: 'Q4 Product Roadmap',
          owner_id: 'u1',
          owner_name: 'Alice Chen',
          owner_email: 'alice@ajaia.dev',
          access_role: 'owner',
          can_export: true,
          can_invite: true,
          share_count: 1,
          revision: 2,
          created_at: '2026-12-01T10:00:00.000Z',
          updated_at: '2026-12-06T12:00:00.000Z',
        },
        {
          id: 'doc-2',
          title: 'Shared Team Notes',
          owner_id: 'u2',
          owner_name: 'Marcus Vance',
          owner_email: 'marcus@ajaia.dev',
          access_role: 'commenter',
          can_export: true,
          can_invite: false,
          share_count: 1,
          revision: 1,
          created_at: '2026-12-02T10:00:00.000Z',
          updated_at: '2026-12-05T12:00:00.000Z',
        },
      ],
    });
    const deleteSpy = vi.spyOn(api.documents, 'delete').mockResolvedValue({ ok: true });
    const onOpenDocument = vi.fn();
    const onNotify = vi.fn();

    render(
      <DashboardView
        user={user}
        onOpenDocument={onOpenDocument}
        onLogout={vi.fn()}
        onNotify={onNotify}
      />
    );

    expect(await screen.findByText('Q4 Product Roadmap')).toBeInTheDocument();
    expect(screen.getByText('Shared Team Notes')).toBeInTheDocument();
    expect(screen.getByText(/Shared by Marcus Vance/i)).toBeInTheDocument();
    expect(screen.getByText('Commenter')).toBeInTheDocument();

    // Switch filter to Shared with Me
    fireEvent.click(screen.getByRole('button', { name: 'Shared with Me' }));
    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith('shared', '');
    });

    // Trigger delete on owned doc and confirm
    fireEvent.click(screen.getByRole('button', { name: 'Delete Q4 Product Roadmap' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(/Delete document\?/i);
    fireEvent.click(screen.getByRole('button', { name: 'Delete document' }));

    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith('doc-1');
    });
  });

  it('manages commenter role and granular capability toggles in ShareModal', async () => {
    vi.spyOn(api.shares, 'list').mockResolvedValue({
      owner: { id: 'u1', name: 'Alice Chen', email: 'alice@ajaia.dev' },
      can_manage_shares: true,
      shares: [],
    });
    const inviteSpy = vi.spyOn(api.shares, 'invite').mockResolvedValue({
      share: {
        id: 's1',
        document_id: 'doc-1',
        user_id: 'u2',
        user_name: 'Marcus Vance',
        user_email: 'marcus@ajaia.dev',
        permission: 'commenter',
        can_export: false,
        can_invite: false,
        created_at: new Date().toISOString(),
      },
    });

    render(
      <ShareModal
        open={true}
        documentId="doc-1"
        documentTitle="Q4 Product Roadmap"
        onClose={vi.fn()}
      />
    );

    expect(await screen.findByText('Alice Chen')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/collaborator email/i), {
      target: { value: 'marcus@ajaia.dev' },
    });
    fireEvent.change(screen.getByLabelText(/permission level/i), {
      target: { value: 'commenter' },
    });
    fireEvent.click(screen.getByLabelText(/allow pdf\/markdown export/i));
    fireEvent.click(screen.getByRole('button', { name: /invite/i }));

    await waitFor(() => {
      expect(inviteSpy).toHaveBeenCalledWith('doc-1', 'marcus@ajaia.dev', 'commenter', {
        can_export: false,
        can_invite: false,
      });
      expect(screen.getByText('Marcus Vance')).toBeInTheDocument();
    });
  });

  it('allows resolving comments inside CommentsPanel and refreshes comment state', async () => {
    const updateSpy = vi.spyOn(api.comments, 'updateStatus').mockResolvedValue({
      comment: {
        id: 'c1',
        document_id: 'doc-1',
        author_id: 'u3',
        author_name: 'Elena Park',
        author_email: 'elena@ajaia.dev',
        parent_id: null,
        quote_text: 'Q3',
        body: 'Confirm Q3 launch window',
        status: 'resolved',
        resolved_by: 'u1',
        resolved_by_name: 'Alice Chen',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    });
    const onCommentsChanged = vi.fn().mockResolvedValue(undefined);

    render(
      <CommentsPanel
        documentId="doc-1"
        currentUserId="u1"
        isOwner={true}
        canEdit={true}
        canComment={true}
        comments={[
          {
            id: 'c1',
            document_id: 'doc-1',
            author_id: 'u3',
            author_name: 'Elena Park',
            author_email: 'elena@ajaia.dev',
            parent_id: null,
            quote_text: 'Q3',
            body: 'Confirm Q3 launch window',
            status: 'open',
            resolved_by: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ]}
        loading={false}
        onCaptureSelection={() => ''}
        onCommentsChanged={onCommentsChanged}
        onClose={vi.fn()}
        onNotify={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /resolve comment/i }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith('doc-1', 'c1', 'resolved');
      expect(onCommentsChanged).toHaveBeenCalledTimes(1);
    });
  });
});
