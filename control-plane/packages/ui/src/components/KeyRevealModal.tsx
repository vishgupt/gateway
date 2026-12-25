import { useState } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';
import { Button, Modal } from './ui';

export function KeyRevealModal({
  title,
  apiKey,
  onClose,
}: {
  title: string;
  apiKey: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <div className="mb-4 flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
        <KeyRound size={15} className="mt-0.5 shrink-0 text-amber-500" />
        <p className="leading-relaxed">
          Copy this key now — it will not be shown again.
        </p>
      </div>
      <div className="flex items-stretch gap-2">
        <code className="flex-1 break-all rounded-lg bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-100">
          {apiKey}
        </code>
        <Button
          variant="outline"
          onClick={() => {
            navigator.clipboard?.writeText(apiKey);
            setCopied(true);
          }}
          className="shrink-0"
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </Modal>
  );
}
