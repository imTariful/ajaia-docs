import { AlertCircle, ArrowRight, FileText } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError, api } from '../lib/api';
import type { User } from '../types';

interface AuthViewProps {
  initialMode?: 'login' | 'register';
  sessionExpiredMessage?: string | null;
  onSuccess: (user: User) => void;
}

const DEMO_ACCOUNTS = [
  {
    name: 'Alice Chen',
    roleHint: 'Primary author',
    email: 'alice@ajaia.dev',
    password: 'Password123!',
  },
  {
    name: 'Marcus Vance',
    roleHint: 'Editor collaborator',
    email: 'marcus@ajaia.dev',
    password: 'Password123!',
  },
  {
    name: 'Elena Rostova',
    roleHint: 'Viewer & access test',
    email: 'elena@ajaia.dev',
    password: 'Password123!',
  },
];

export function AuthView({
  initialMode = 'login',
  sessionExpiredMessage,
  onSuccess,
}: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(sessionExpiredMessage || null);
  const [submitting, setSubmitting] = useState(false);

  const switchMode = (next: 'login' | 'register') => {
    setMode(next);
    setError(null);
  };

  const validateClient = (): string | null => {
    if (mode === 'register' && name.trim().length < 2) {
      return 'Full name must be at least 2 characters.';
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return 'Enter a valid email address.';
    }
    if (mode === 'register' && password.length < 8) {
      return 'Password must be at least 8 characters.';
    }
    if (mode === 'login' && password.length === 0) {
      return 'Enter your password.';
    }
    return null;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const clientError = validateClient();
    if (clientError) {
      setError(clientError);
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const result =
        mode === 'login'
          ? await api.auth.login(email.trim(), password)
          : await api.auth.register(name.trim(), email.trim(), password);
      onSuccess(result.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to reach the server. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemoLogin = async (demoEmail: string, demoPassword: string) => {
    setMode('login');
    setEmail(demoEmail);
    setPassword(demoPassword);
    setError(null);
    setSubmitting(true);
    try {
      const result = await api.auth.login(demoEmail, demoPassword);
      onSuccess(result.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Demo login failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center px-4 py-10 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Left editorial workspace overview */}
        <div className="lg:col-span-5 flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-7 sm:p-8">
          <div>
            <div className="flex items-center gap-2.5 text-slate-900">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
                <FileText className="h-5 w-5" aria-hidden="true" />
              </div>
              <span className="text-lg font-bold tracking-tight whitespace-nowrap">Ajaia Docs</span>
            </div>

            <h1 className="mt-7 text-2xl font-bold tracking-tight text-slate-900 text-balance">
              Focused writing, structured formatting, and clear collaboration.
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">
              Create rich-text documents, import existing Markdown, text, or Word files, and share
              with explicit Viewer or Editor permissions enforced by the server.
            </p>
          </div>

          <div className="mt-8 pt-6 border-t border-slate-100">
            <h2 className="text-xs font-semibold text-slate-900 tracking-wide">
              Demo Reviewer Accounts
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Password for all seeded accounts:{' '}
              <code className="font-mono text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded">
                Password123!
              </code>
            </p>
            <div className="mt-3 space-y-2">
              {DEMO_ACCOUNTS.map((account) => (
                <button
                  key={account.email}
                  type="button"
                  disabled={submitting}
                  onClick={() => handleDemoLogin(account.email, account.password)}
                  className="w-full flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-left transition-colors hover:border-blue-300 hover:bg-blue-50/40 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 truncate">
                      {account.name}
                    </div>
                    <div className="text-xs text-slate-500 truncate">
                      {account.email} · {account.roleHint}
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right authentication form */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-7 sm:p-9 flex flex-col justify-center">
          <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-5">
            <div>
              <h2 className="text-xl font-bold tracking-tight text-slate-900">
                {mode === 'login' ? 'Sign in to your workspace' : 'Create your account'}
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                {mode === 'login'
                  ? 'Access your personal and shared documents.'
                  : 'Start creating and sharing formatted documents.'}
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 shrink-0">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={() => switchMode('register')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'register'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Register
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-5 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-800"
            >
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-red-600" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-sm font-medium text-slate-700">
                  Full name
                </label>
                <input
                  id="auth-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ada Lovelace"
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-sm font-medium text-slate-700">
                Email address
              </label>
              <input
                id="auth-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-sm font-medium text-slate-700">
                Password
              </label>
              <input
                id="auth-password"
                name="password"
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter your password'}
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
              >
                {submitting
                  ? mode === 'login'
                    ? 'Signing in...'
                    : 'Creating account...'
                  : mode === 'login'
                    ? 'Sign in'
                    : 'Create account'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
