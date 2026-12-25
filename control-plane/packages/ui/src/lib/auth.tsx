import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { api, getToken, setToken, setUnauthorizedHandler } from './api';
import type { Claims, Organization, Workspace } from './types';

const ORG_KEY = 'portkey_admin_org_id';

export interface AuthContextValue {
  token: string | null;
  auth: Claims | null;
  organization: { id: string; name: string } | null;
  workspace: { id: string; name: string } | null;
  organizations: Organization[];
  workspaces: Workspace[];
  loading: boolean;
  login: (password: string) => Promise<void>;
  logout: () => void;
  refreshContext: () => Promise<void>;
  switchWorkspace: (workspaceId: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string | null>(getToken());
  const [auth, setAuth] = useState<Claims | null>(null);
  const [organization, setOrganization] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [workspace, setWorkspace] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState<boolean>(!!getToken());

  const logout = () => {
    setToken(null);
    setTokenState(null);
    setAuth(null);
    setOrganization(null);
    setWorkspace(null);
    setOrganizations([]);
    setWorkspaces([]);
  };

  const loadContext = async () => {
    const [me, orgs, wss] = await Promise.all([
      api.me(),
      api.organizations.list(),
      api.workspaces.list(),
    ]);
    setAuth(me.auth);
    setOrganization(me.organization);
    setWorkspace(me.workspace);
    setOrganizations(orgs);
    setWorkspaces(wss);
    if (me.organization) localStorage.setItem(ORG_KEY, me.organization.id);
  };

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setTokenState(null);
      setAuth(null);
      setOrganization(null);
      setWorkspace(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    setLoading(true);
    loadContext()
      .catch(() => {
        logout();
      })
      .finally(() => setLoading(false));
  }, [token]);

  const login = async (password: string) => {
    const res = await api.login(password);
    setToken(res.token);
    setTokenState(res.token);
    setAuth(res.auth);
    await loadContext();
  };

  const refreshContext = async () => {
    await loadContext();
  };

  const switchWorkspace = async (workspaceId: string) => {
    const res = await api.switchWorkspace(workspaceId);
    setToken(res.token);
    setTokenState(res.token);
    setAuth(res.auth);
    setOrganization(res.organization);
    setWorkspace(res.workspace);
    localStorage.setItem(ORG_KEY, res.organization.id);
    await loadContext();
  };

  return (
    <AuthContext.Provider
      value={{
        token,
        auth,
        organization,
        workspace,
        organizations,
        workspaces,
        loading,
        login,
        logout,
        refreshContext,
        switchWorkspace,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}
