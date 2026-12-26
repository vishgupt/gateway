import { Building2, FolderKanban, Globe } from 'lucide-react';
import { useScope, type ScopeView } from '../lib/scope';
import { cn } from './ui';

const options: Array<{
  value: ScopeView;
  label: string;
  icon: typeof Globe;
  active: string;
}> = [
  {
    value: 'global',
    label: 'Global',
    icon: Globe,
    active:
      'bg-indigo-500/20 text-indigo-200 ring-1 ring-inset ring-indigo-400/40',
  },
  {
    value: 'organization',
    label: 'Organization',
    icon: Building2,
    active: 'bg-sky-500/20 text-sky-200 ring-1 ring-inset ring-sky-400/40',
  },
  {
    value: 'workspace',
    label: 'Workspace',
    icon: FolderKanban,
    active:
      'bg-emerald-500/20 text-emerald-200 ring-1 ring-inset ring-emerald-400/40',
  },
];

export function ScopeSwitcher() {
  const { view, switchView, canEnterWorkspace } = useScope();
  return (
    <div
      role="group"
      aria-label="Scope view"
      className="grid grid-cols-3 gap-1 rounded-xl bg-white/5 p-1"
    >
      {options.map((option) => {
        const Icon = option.icon;
        const disabled = option.value === 'workspace' && !canEnterWorkspace;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={view === option.value}
            disabled={disabled}
            title={
              disabled
                ? 'Create a workspace in the selected organization first'
                : `${option.label} view`
            }
            onClick={() => {
              void switchView(option.value);
            }}
            className={cn(
              'flex flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[10px] font-semibold leading-none transition-colors disabled:cursor-not-allowed disabled:opacity-40',
              view === option.value
                ? option.active
                : 'text-slate-400 hover:bg-white/5 hover:text-slate-100'
            )}
          >
            <Icon size={14} />
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
