export interface UsageTotals {
  promptTokens: number;
  completionTokens: number;
}

function num(v: any): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function mergeUsage(target: UsageTotals, usage: any): boolean {
  if (!usage || typeof usage !== 'object') return false;
  let found = false;
  const prompt = num(usage.prompt_tokens) ?? num(usage.input_tokens);
  const completion = num(usage.completion_tokens) ?? num(usage.output_tokens);
  const total = num(usage.total_tokens);
  if (prompt !== undefined) {
    target.promptTokens = prompt;
    found = true;
  }
  if (completion !== undefined) {
    target.completionTokens = completion;
    found = true;
  }
  if (prompt === undefined && completion === undefined && total !== undefined) {
    target.promptTokens = total;
    found = true;
  }
  return found;
}

export function extractUsageFromJson(json: any): UsageTotals | null {
  if (!json || typeof json !== 'object') return null;
  const totals: UsageTotals = { promptTokens: 0, completionTokens: 0 };
  let found = false;
  if (mergeUsage(totals, json.usage)) found = true;
  if (mergeUsage(totals, json.message?.usage)) found = true;
  if (mergeUsage(totals, json.response?.usage)) found = true;
  return found ? totals : null;
}

export function tapSseUsage(
  stream: ReadableStream<Uint8Array>,
  onUsage: (usage: UsageTotals) => void,
  onDone?: () => void
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const totals: UsageTotals = { promptTokens: 0, completionTokens: 0 };
  let buffer = '';
  let found = false;

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    try {
      const event = JSON.parse(payload);
      if (mergeUsage(totals, event.usage)) found = true;
      if (mergeUsage(totals, event.message?.usage)) found = true;
      if (mergeUsage(totals, event.response?.usage)) found = true;
    } catch {
      // ignore non-JSON SSE data
    }
  };

  const processText = (text: string, flush = false) => {
    buffer += text;
    const lines = buffer.split('\n');
    buffer = flush ? '' : lines.pop() ?? '';
    for (const line of lines) processLine(line);
    if (flush && buffer) {
      processLine(buffer);
      buffer = '';
    }
  };

  return stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        processText(decoder.decode(chunk, { stream: true }));
      },
      flush() {
        processText(decoder.decode(), true);
        if (found) onUsage(totals);
        onDone?.();
      },
    })
  );
}
