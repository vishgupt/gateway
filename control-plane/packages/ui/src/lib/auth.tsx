import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { api, getToken, setToken, setUnauthorizedHandler } from './api';
import type { Claims } from './types';

interface AuthContextValue {
  token: string | null;
  auth: Claims | null;
  loading: boolean;
  login: (password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string | null>(getToken());
  const [auth, setAuth] = useState<Claims | null>(null);
  const [loading, setLoading] = useState<boolean>(!!getToken());

  const logout = () => {
    setToken(null);
    setTokenState(null);
    setAuth(null);
  };

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setTokenState(null);
      setAuth(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    setLoading(true);
    api
      .me()
      .then((res) => setAuth(res.auth))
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
  };

  return (
    <AuthContext.Provider value={{ token, auth, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
