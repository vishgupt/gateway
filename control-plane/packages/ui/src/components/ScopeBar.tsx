import { Building2, FolderKanban, Globe } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useOptionalDeploy } from '../lib/deploy';
import { useScope } from '../lib/scope';

export function ScopeBar() {
  const { view, selectedOrganization } = useScope();
  const { organization, workspace } = useAuth();
  const deploy = useOptionalDeploy();

  if (view === 'global') {
    return (
      <div className="mb-6 flex items-start gap-3 rounded-xl border border-indigo-100 bg-indigo-50/60 px-4 py-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-100 text-indigo-700">
          <Globe size={16} />
        </div>
        <div className="min-w-0">
          <div className="text-sm font-semibold text-indigo-950">
            Global view
          </div>
          <p className="mt-0.5 text-xs text-indigo-800/80">
            Platform-wide. Organizations and global model pricing apply across
            all tenants; workspaces pick up price changes on their next
            deployment.
          </p>
        </div>
      </div>
    );
  }

  if (view === 'organization') {
    return (
      <div className="mb-6 flex items-start gap-3 rounded-xl border border-sky-100 bg-sky-50/60 px-4 py-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-100 text-sky-700">
          <Building2 size={16} />
        </div>
        <div className="min-w-0">
          <div className="text-sm font-semibold text-sky-950">
            Organization view ·{' '}
            {selectedOrganization?.name ??
              organization?.name ??
              'No organization'}
          </div>
          <p className="mt-0.5 text-xs text-sky-800/80">
            Defaults for every workspace in this organization. Workspaces
            inherit unless they override; changes apply on each workspace's next
            deployment.
          </p>
        </div>
      </div>
    );
  }

  const active = deploy?.status?.active;
  return (
    <div className="mb-6 flex items-start gap-3 rounded-xl border border-emerald-100 bg-emerald-50/60 px-4 py-3">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
        <FolderKanban size={16} />
      </div>
      <div className="min-w-0">
        <div className="text-sm font-semibold text-emerald-950">
          Workspace view · {organization?.name ?? 'Organization'} /{' '}
          {workspace?.name ?? 'Workspace'}
        </div>
        <p className="mt-0.5 text-xs text-emerald-800/80">
          Draft configuration. Changes reach the data plane only after Deploy.
          {active
            ? ` Live deployment v${active.version}.`
            : ' No live deployment yet.'}
        </p>
      </div>
    </div>
  );
}
