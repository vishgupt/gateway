import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProvidersPage } from './pages/ProvidersPage';
import { RoutingConfigsPage } from './pages/RoutingConfigsPage';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { ModelPricesPage } from './pages/ModelPricesPage';
import { EnforcementsPage } from './pages/EnforcementsPage';
import { RollbackPage } from './pages/RollbackPage';
import { OrganizationsPage } from './pages/OrganizationsPage';
import { WorkspacesPage } from './pages/WorkspacesPage';

function ProtectedLayout() {
  const { token, loading, auth } = useAuth();
  if (loading) {
    return <div className="p-8 text-sm text-gray-500">Loading…</div>;
  }
  if (!token) return <Navigate to="/login" replace />;
  return <Layout key={auth?.workspaceId ?? 'none'} />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<ProtectedLayout />}>
        <Route path="/overview" element={<OverviewPage />} />
        <Route path="/organizations" element={<OrganizationsPage />} />
        <Route path="/workspaces" element={<WorkspacesPage />} />
        <Route path="/providers" element={<ProvidersPage />} />
        <Route path="/routing-configs" element={<RoutingConfigsPage />} />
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
