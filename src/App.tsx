import { useCallback, useEffect, useState } from 'react';
import { AuthView } from './components/AuthView';
import { DashboardView } from './components/DashboardView';
import { EditorView } from './components/EditorView';
import { ToastContainer, type ToastMessage } from './components/Toast';
import { api, setUnauthorizedHandler } from './lib/api';
import type { User } from './types';

function parseRoute(pathname: string): { view: 'dashboard' } | { view: 'editor'; docId: string } {
  const match = pathname.match(/^\/documents\/([^/]+)$/);
  if (match && match[1]) {
    return { view: 'editor', docId: decodeURIComponent(match[1]) };
  }
  return { view: 'dashboard' };
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(null);
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const pushToast = useCallback((type: ToastMessage['type'], message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setSessionExpiredMessage('Your session expired. Please sign in again.');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let active = true;
    api.auth
      .session()
      .then((res) => {
        if (!active) return;
        setUser(res.user);
      })
      .catch(() => {
        if (!active) return;
        setUser(null);
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRoute(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateToDashboard = useCallback(() => {
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
    setRoute({ view: 'dashboard' });
  }, []);

  const navigateToDocument = useCallback((docId: string) => {
    const targetPath = `/documents/${encodeURIComponent(docId)}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRoute({ view: 'editor', docId });
  }, []);

  const handleAuthSuccess = (authenticatedUser: User) => {
    setUser(authenticatedUser);
    setSessionExpiredMessage(null);
  };

  const handleLogout = async () => {
    try {
      await api.auth.logout();
    } catch {
      // Clear client state regardless
    }
    setUser(null);
    setSessionExpiredMessage(null);
    navigateToDashboard();
    pushToast('info', 'Signed out.');
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-sm font-medium text-slate-500">Loading workspace...</div>
      </div>
    );
  }

  return (
    <>
      {!user ? (
        <AuthView
          sessionExpiredMessage={sessionExpiredMessage}
          onSuccess={handleAuthSuccess}
        />
      ) : route.view === 'editor' ? (
        <EditorView
          key={route.docId}
          documentId={route.docId}
          currentUser={user}
          onBack={navigateToDashboard}
          onNotify={pushToast}
        />
      ) : (
        <DashboardView
          user={user}
          onOpenDocument={navigateToDocument}
          onLogout={handleLogout}
          onNotify={pushToast}
        />
      )}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
