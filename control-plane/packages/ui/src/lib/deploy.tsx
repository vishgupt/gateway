import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api } from './api';
import { useAuth } from './auth';
import type { DeploymentStatus, DeploymentSummary } from './types';

interface DeployContextValue {
  status: DeploymentStatus | null;
  deployments: DeploymentSummary[];
  loading: boolean;
  deploying: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  deploy: (note?: string) => Promise<void>;
  forceFail: (id: string, reason?: string) => Promise<void>;
}

const DeployContext = createContext<DeployContextValue | null>(null);

export function DeployProvider({ children }: { children: ReactNode }) {
  const { token, auth } = useAuth();
  const workspaceId = auth?.workspaceId;
  const [status, setStatus] = useState<DeploymentStatus | null>(null);
  const [deployments, setDeployments] = useState<DeploymentSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deployAttemptRef = useRef<{ signature: string; key: string } | null>(
    null
  );

  const refresh = useCallback(async () => {
    if (!token || !workspaceId) {
      setStatus(null);
      setDeployments([]);
      return;
    }
    setLoading(true);
    try {
      const [nextStatus, list] = await Promise.all([
        api.deployments.status(),
        api.deployments.list(),
      ]);
      setStatus(nextStatus);
      setDeployments(list);
      setError(null);
    } catch (err: any) {
      setError(err?.message ?? 'Failed to load deployment status');
    } finally {
      setLoading(false);
    }
  }, [token, workspaceId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onMutation = () => {
      void refresh();
    };
    window.addEventListener('gateway:admin-mutation', onMutation);
    return () =>
      window.removeEventListener('gateway:admin-mutation', onMutation);
  }, [refresh]);

  const deploy = useCallback(
    async (note?: string) => {
      setDeploying(true);
      setError(null);
      const expectedDraftRevision = status?.draftRevision;
      const signature = JSON.stringify({
        workspaceId: workspaceId ?? null,
        expectedDraftRevision: expectedDraftRevision ?? null,
        note: note ?? null,
      });
      if (
        !deployAttemptRef.current ||
        deployAttemptRef.current.signature !== signature
      ) {
        const key =
          typeof crypto !== 'undefined' &&
          typeof (crypto as any).randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        deployAttemptRef.current = { signature, key };
      }
      const idempotencyKey = deployAttemptRef.current.key;
      try {
        await api.deployments.create({
          expectedDraftRevision,
          ...(note ? { note } : {}),
          idempotencyKey,
        });
        deployAttemptRef.current = null;
        await refresh();
      } catch (err: any) {
        const statusCode = Number(err?.status);
        if (statusCode >= 400 && statusCode < 500) {
          deployAttemptRef.current = null;
        }
        setError(err?.message ?? 'Deploy failed');
        await refresh();
        throw err;
      } finally {
        setDeploying(false);
      }
    },
    [status?.draftRevision, workspaceId, refresh]
  );

  const forceFail = useCallback(
    async (id: string, reason?: string) => {
      setError(null);
      try {
        await api.deployments.fail(id, reason);
        await refresh();
      } catch (err: any) {
        setError(err?.message ?? 'Failed to force-fail deployment');
        await refresh();
        throw err;
      }
    },
    [refresh]
  );

  return (
    <DeployContext.Provider
      value={{
        status,
        deployments,
        loading,
        deploying,
        error,
        refresh,
        deploy,
        forceFail,
      }}
    >
      {children}
    </DeployContext.Provider>
  );
}

export function useDeploy(): DeployContextValue {
  const ctx = useContext(DeployContext);
  if (!ctx) throw new Error('useDeploy must be used within DeployProvider');
  return ctx;
}

export function useOptionalDeploy(): DeployContextValue | null {
  return useContext(DeployContext);
}
