import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { KeyRound, Layers, ShieldCheck, Sparkles, Zap } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { Button, ErrorBanner, Field, Input } from '../components/ui';

const highlights = [
  {
    icon: Layers,
    title: 'Versioned routing sync',
    description: 'Release, roll back, and roll out routing changes safely.',
  },
  {
    icon: ShieldCheck,
    title: 'Governance built in',
    description: 'Budgets, rate limits, and gateway settings per workspace.',
  },
  {
    icon: KeyRound,
    title: 'Keys and access',
    description: 'Manage providers, API keys, and scopes in one place.',
  },
];

export function LoginPage() {
  const { login, token } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (token) navigate('/workspace/overview', { replace: true });
  }, [token, navigate]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await login(password);
      navigate('/workspace/overview', { replace: true });
    } catch (err: any) {
      setError(
        err?.message === 'login_not_configured'
          ? 'Console login is not configured (ADMIN_CONSOLE_PASSWORD).'
          : err?.message === 'invalid_credentials'
            ? 'Invalid credentials'
            : err?.message ?? 'Login failed'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid min-h-screen bg-slate-50 lg:grid-cols-2">
      <div className="relative hidden overflow-hidden bg-slate-950 p-12 lg:flex lg:flex-col">
        <div
          aria-hidden
          className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-indigo-600/20 blur-3xl"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-violet-600/15 blur-3xl"
        />
        <div className="relative flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-lg shadow-indigo-950/50">
            <Zap size={20} strokeWidth={2.4} />
          </div>
          <div>
            <div className="text-sm font-semibold text-white">Gateway</div>
            <div className="text-xs font-medium tracking-wide text-slate-400">
              Control Plane
            </div>
          </div>
        </div>

        <div className="relative mt-auto">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-indigo-400/20 bg-indigo-500/10 px-3 py-1 text-xs font-medium text-indigo-200">
            <Sparkles size={13} />
            Admin console
          </div>
          <h2 className="max-w-md text-3xl font-semibold leading-tight tracking-tight text-white">
            Operate your AI gateway with clarity and control.
          </h2>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-slate-400">
            One console for organizations, workspaces, routing configs, keys,
            and governance policies.
          </p>

          <div className="mt-10 space-y-5">
            {highlights.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="flex gap-3">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/5 text-indigo-300 ring-1 ring-inset ring-white/10">
                    <Icon size={15} />
                  </div>
                  <div>
                    <div className="text-sm font-medium text-white">
                      {item.title}
                    </div>
                    <div className="mt-0.5 text-xs leading-relaxed text-slate-400">
                      {item.description}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-sm">
              <Zap size={20} strokeWidth={2.4} />
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-900">
                Gateway
              </div>
              <div className="text-xs font-medium text-slate-500">
                Control Plane
              </div>
            </div>
          </div>

          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Sign in to the console
          </h1>
          <p className="mt-1.5 text-sm text-slate-500">
            Enter your console password to continue.
          </p>

          <div className="mt-8 rounded-2xl border border-slate-200 bg-white p-6 shadow-card">
            <ErrorBanner message={error} />
            <form onSubmit={onSubmit} className="space-y-4">
              <Field label="Console password">
                <Input
                  type="password"
                  placeholder="••••••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoFocus
                />
              </Field>
              <Button
                type="submit"
                disabled={saving}
                className="w-full"
                size="md"
              >
                {saving ? 'Signing in…' : 'Sign in'}
              </Button>
            </form>
          </div>

          <p className="mt-5 text-center text-xs text-slate-400">
            Access is restricted to authorized administrators.
          </p>
        </div>
      </div>
    </div>
  );
}
