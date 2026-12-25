import { useState } from 'react';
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
        className="w-full rounded-md border border-gray-300 p-2 font-mono text-xs"
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="mt-1 flex items-center gap-2">
        <Button type="button" variant="outline" onClick={format}>
          Format
        </Button>
        {formatError && (
          <span className="text-xs text-red-600">{formatError}</span>
        )}
      </div>
    </div>
  );
}
