import { useState } from 'react';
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
      <p className="mb-2 text-sm text-gray-600">
        Copy this key now — it will not be shown again.
      </p>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all rounded bg-gray-100 p-2 text-xs">
          {apiKey}
        </code>
        <Button
          variant="outline"
          onClick={() => {
            navigator.clipboard?.writeText(apiKey);
            setCopied(true);
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </Modal>
  );
}
