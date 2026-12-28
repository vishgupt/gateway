import { createHash } from 'crypto';

export function shouldSampleDebug(
  requestId: string,
  rate: number | undefined,
  enabled: boolean
): boolean {
  if (!enabled) return false;
  const effective = rate === undefined ? 1 : Math.min(1, Math.max(0, rate));
  if (effective <= 0) return false;
  if (effective >= 1) return true;
  const digest = createHash('sha256').update(requestId).digest();
  const fraction = digest.readUInt32BE(0) / 0xffffffff;
  return fraction < effective;
}
