import { useState } from 'react';
import { Braces } from 'lucide-react';
import { Button } from './ui';

export function JsonEditor({
  value,
  onChange,
  rows = 8,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  ariaLabel?: string;
}) {
  const [formatError, setFormatError] = useState<string | null>(null);

  const format = () => {
    try {
      onChange(JSON.stringify(JSON.parse(value), null, 2));
      setFormatError(null);
    } catch {
      setFormatError('Invalid JSON');
    }
  };

  return (
    <div>
      <textarea
        aria-label={ariaLabel}
        className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800 shadow-sm transition placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
        rows={rows}
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="mt-1.5 flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={format}>
          <Braces size={13} />
          Format
        </Button>
        {formatError && (
          <span className="text-xs font-medium text-red-600">
            {formatError}
          </span>
        )}
      </div>
    </div>
  );
}
