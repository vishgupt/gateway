import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProvidersPage } from './pages/ProvidersPage';
import { ConfigsPage } from './pages/ConfigsPage';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { ModelPricesPage } from './pages/ModelPricesPage';
import { EnforcementsPage } from './pages/EnforcementsPage';
import { RollbackPage } from './pages/RollbackPage';

function Protected({ children }: { children: ReactNode }) {
  const { token, loading } = useAuth();
  if (loading) {
    return <div className="p-8 text-sm text-gray-500">Loading…</div>;
  }
  if (!token) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <Protected>
            <Layout />
          </Protected>
        }
      >
        <Route path="/overview" element={<OverviewPage />} />
        <Route path="/providers" element={<ProvidersPage />} />
        <Route path="/configs" element={<ConfigsPage />} />
        <Route path="/api-keys" element={<ApiKeysPage />} />
        <Route path="/policies" element={<PoliciesPage />} />
        <Route path="/model-prices" element={<ModelPricesPage />} />
        <Route path="/enforcements" element={<EnforcementsPage />} />
        <Route path="/rollback" element={<RollbackPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/overview" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AuthProvider>
  );
}
