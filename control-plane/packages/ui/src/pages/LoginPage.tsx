import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { Button, Card, ErrorBanner, Field, Input } from '../components/ui';

export function LoginPage() {
  const { login, token } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (token) navigate('/overview', { replace: true });
  }, [token, navigate]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await login(password);
      navigate('/overview', { replace: true });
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
    <div className="flex min-h-screen items-center justify-center bg-gray-50 p-4">
      <Card className="w-full max-w-sm">
        <h1 className="mb-4 text-lg font-semibold">Gateway Control Plane</h1>
        <ErrorBanner message={error} />
        <form onSubmit={onSubmit} className="space-y-4">
          <Field label="Console password">
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus
            />
          </Field>
          <Button type="submit" disabled={saving} className="w-full">
            {saving ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
      </Card>
    </div>
  );
}
