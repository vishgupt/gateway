import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { DeployProvider } from './lib/deploy';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProvidersPage } from './pages/ProvidersPage';
import { RoutingConfigsPage } from './pages/RoutingConfigsPage';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { ModelPricesPage } from './pages/ModelPricesPage';
import { GatewaySettingsPage } from './pages/GatewaySettingsPage';
import { OrganizationsPage } from './pages/OrganizationsPage';
import { WorkspacesPage } from './pages/WorkspacesPage';
import { GuardrailsPage } from './pages/GuardrailsPage';
import { DeploymentsPage } from './pages/DeploymentsPage';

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
        <Route path="/guardrails" element={<GuardrailsPage />} />
        <Route path="/deployments" element={<DeploymentsPage />} />
        <Route path="/api-keys" element={<ApiKeysPage />} />
        <Route path="/policies" element={<PoliciesPage />} />
        <Route path="/model-prices" element={<ModelPricesPage />} />
        <Route path="/gateway-settings" element={<GatewaySettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/overview" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <DeployProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </DeployProvider>
    </AuthProvider>
  );
}
