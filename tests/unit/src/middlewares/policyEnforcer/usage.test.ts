import {
  extractUsageFromJson,
  tapSseUsage,
} from '../../../../../src/middlewares/policyEnforcer/usage';

describe('usage extraction', () => {
  it('extracts OpenAI-style usage', () => {
    expect(
      extractUsageFromJson({
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      })
    ).toEqual({ promptTokens: 10, completionTokens: 5 });
    expect(extractUsageFromJson({ choices: [] })).toBeNull();
  });

  it('taps SSE stream without modifying bytes', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
      'data: {"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n',
      'data: [DONE]\n\n',
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(encoder.encode(c));
        controller.close();
      },
    });
    const seen: any[] = [];
    const done = jest.fn();
    const reader = tapSseUsage(stream, (u) => seen.push(u), done).getReader();
    const out: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) out.push(value);
    }
    const decoded = out.map((c) => new TextDecoder().decode(c)).join('');
    expect(decoded).toBe(chunks.join(''));
    expect(seen[0]).toEqual({ promptTokens: 7, completionTokens: 3 });
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('calls onDone even when no usage is present', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n')
        );
        controller.close();
      },
    });
    const seen: any[] = [];
    const done = jest.fn();
    const reader = tapSseUsage(stream, (u) => seen.push(u), done).getReader();
    for (;;) {
      const { done: finished } = await reader.read();
      if (finished) break;
    }
    expect(seen).toHaveLength(0);
    expect(done).toHaveBeenCalledTimes(1);
  });
});
