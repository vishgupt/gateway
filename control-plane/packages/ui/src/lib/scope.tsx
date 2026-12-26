import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './auth';
import type { Organization, Workspace } from './types';

export type ScopeView = 'global' | 'organization' | 'workspace';

const ORG_KEY = 'portkey_admin_org_id';
const WORKSPACE_KEY = 'portkey_admin_workspace_id';

function viewFromPath(pathname: string): ScopeView {
  if (pathname.startsWith('/global')) return 'global';
  if (pathname.startsWith('/org')) return 'organization';
  return 'workspace';
}

interface ScopeContextValue {
  view: ScopeView;
  selectedOrgId: string | null;
  selectedOrganization: Organization | null;
  selectedWorkspaceId: string | null;
  orgWorkspaces: Workspace[];
  canEnterWorkspace: boolean;
  switchView: (view: ScopeView) => Promise<void>;
  selectOrg: (orgId: string) => Promise<void>;
  selectWorkspace: (workspaceId: string) => Promise<void>;
  openOrganization: (orgId: string) => void;
  openWorkspace: (workspace: Workspace) => Promise<void>;
}

const ScopeContext = createContext<ScopeContextValue | null>(null);

export function ScopeProvider({ children }: { children: ReactNode }) {
  const {
    auth,
    organization,
    workspace,
    organizations,
    workspaces,
    switchWorkspace,
  } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const view = viewFromPath(location.pathname);
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(() =>
    localStorage.getItem(ORG_KEY)
  );

  useEffect(() => {
    if (!organizations.length) return;
    if (selectedOrgId && organizations.some((o) => o.id === selectedOrgId)) {
      return;
    }
    const fallback =
      organization?.id && organizations.some((o) => o.id === organization.id)
        ? organization.id
        : organizations[0].id;
    setSelectedOrgId(fallback);
    localStorage.setItem(ORG_KEY, fallback);
  }, [organizations, organization?.id, selectedOrgId]);

  useEffect(() => {
    if (view !== 'workspace' || !organization) return;
    if (selectedOrgId !== organization.id) {
      setSelectedOrgId(organization.id);
      localStorage.setItem(ORG_KEY, organization.id);
    }
  }, [view, organization?.id, selectedOrgId]);

  const orgWorkspaces = useMemo(
    () => workspaces.filter((w) => w.organizationId === selectedOrgId),
    [workspaces, selectedOrgId]
  );

  const selectedOrganization =
    organizations.find((o) => o.id === selectedOrgId) ?? null;

  const selectWorkspace = useCallback(
    async (workspaceId: string) => {
      localStorage.setItem(WORKSPACE_KEY, workspaceId);
      if (workspaceId !== auth?.workspaceId) {
        await switchWorkspace(workspaceId);
      }
    },
    [auth?.workspaceId, switchWorkspace]
  );

  const selectOrg = useCallback(
    async (orgId: string) => {
      setSelectedOrgId(orgId);
      localStorage.setItem(ORG_KEY, orgId);
      if (view === 'workspace') {
        const list = workspaces.filter((w) => w.organizationId === orgId);
        if (!list.length) {
          navigate('/org/overview');
          return;
        }
        const remembered = localStorage.getItem(WORKSPACE_KEY);
        const target =
          list.find((w) => w.id === remembered) ??
          list.find((w) => w.id === auth?.workspaceId) ??
          list[0];
        await selectWorkspace(target.id);
      }
    },
    [view, workspaces, auth?.workspaceId, navigate, selectWorkspace]
  );

  const switchView = useCallback(
    async (next: ScopeView) => {
      localStorage.setItem('gateway_ui_view', next);
      if (next === 'global') {
        navigate('/global/overview');
        return;
      }
      if (next === 'organization') {
        navigate('/org/overview');
        return;
      }
      const targetOrgId =
        selectedOrgId ?? organization?.id ?? organizations[0]?.id ?? null;
      const list = workspaces.filter((w) => w.organizationId === targetOrgId);
      if (!list.length) {
        navigate('/org/workspaces');
        return;
      }
      const remembered = localStorage.getItem(WORKSPACE_KEY);
      const target =
        list.find((w) => w.id === remembered) ??
        list.find((w) => w.id === auth?.workspaceId) ??
        list[0];
      await selectWorkspace(target.id);
      navigate('/workspace/overview');
    },
    [
      selectedOrgId,
      organization?.id,
      organizations,
      workspaces,
      auth?.workspaceId,
      selectWorkspace,
      navigate,
    ]
  );

  const openOrganization = useCallback(
    (orgId: string) => {
      setSelectedOrgId(orgId);
      localStorage.setItem(ORG_KEY, orgId);
      navigate('/org/overview');
    },
    [navigate]
  );

  const openWorkspace = useCallback(
    async (target: Workspace) => {
      setSelectedOrgId(target.organizationId);
      localStorage.setItem(ORG_KEY, target.organizationId);
      await selectWorkspace(target.id);
      navigate('/workspace/overview');
    },
    [selectWorkspace, navigate]
  );

  return (
    <ScopeContext.Provider
      value={{
        view,
        selectedOrgId,
        selectedOrganization,
        selectedWorkspaceId: auth?.workspaceId ?? null,
        orgWorkspaces,
        canEnterWorkspace: orgWorkspaces.length > 0,
        switchView,
        selectOrg,
        selectWorkspace,
        openOrganization,
        openWorkspace,
      }}
    >
      {children}
    </ScopeContext.Provider>
  );
}

export function useScope(): ScopeContextValue {
  const ctx = useContext(ScopeContext);
  if (!ctx) throw new Error('useScope must be used within ScopeProvider');
  return ctx;
}

export function useOptionalScope(): ScopeContextValue | null {
  return useContext(ScopeContext);
}
