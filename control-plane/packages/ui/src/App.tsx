import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { DeployProvider } from './lib/deploy';
import { ScopeProvider } from './lib/scope';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { GlobalOverviewPage } from './pages/GlobalOverviewPage';
import { OrgOverviewPage } from './pages/OrgOverviewPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProvidersPage } from './pages/ProvidersPage';
import { RoutingConfigsPage } from './pages/RoutingConfigsPage';
import { GuardrailsPage } from './pages/GuardrailsPage';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { ModelPricesPage } from './pages/ModelPricesPage';
import { GatewaySettingsPage } from './pages/GatewaySettingsPage';
import { OrgGatewayDefaultsPage } from './pages/OrgGatewayDefaultsPage';
import { OrganizationsPage } from './pages/OrganizationsPage';
import { WorkspacesPage } from './pages/WorkspacesPage';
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
        <Route path="/global/overview" element={<GlobalOverviewPage />} />
        <Route path="/global/organizations" element={<OrganizationsPage />} />
        <Route path="/global/model-prices" element={<ModelPricesPage />} />

        <Route path="/org/overview" element={<OrgOverviewPage />} />
        <Route path="/org/workspaces" element={<WorkspacesPage />} />
        <Route
          path="/org/gateway-defaults"
          element={<OrgGatewayDefaultsPage />}
        />

        <Route path="/workspace/overview" element={<OverviewPage />} />
        <Route path="/workspace/deployments" element={<DeploymentsPage />} />
        <Route
          path="/workspace/routing-configs"
          element={<RoutingConfigsPage />}
        />
        <Route path="/workspace/guardrails" element={<GuardrailsPage />} />
        <Route path="/workspace/providers" element={<ProvidersPage />} />
        <Route path="/workspace/api-keys" element={<ApiKeysPage />} />
        <Route path="/workspace/policies" element={<PoliciesPage />} />
        <Route
          path="/workspace/gateway-settings"
          element={<GatewaySettingsPage />}
        />
      </Route>
      <Route path="*" element={<Navigate to="/workspace/overview" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <DeployProvider>
        <BrowserRouter>
          <ScopeProvider>
            <AppRoutes />
          </ScopeProvider>
        </BrowserRouter>
      </DeployProvider>
    </AuthProvider>
  );
}
