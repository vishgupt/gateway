import {
  redactHeaders,
  redactJsonValue,
  serializeDebugValue,
} from '../../../../../src/middlewares/audit/redact';

describe('audit redaction', () => {
  it('redacts credential headers while keeping safe headers', () => {
    expect(
      redactHeaders({
        Authorization: 'Bearer secret',
        Cookie: 'session=secret',
        'x-api-key': 'sk-secret',
        'x-portkey-api-key': 'pk-secret',
        'content-type': 'application/json',
        'x-request-id': 'req-1',
      })
    ).toEqual({
      authorization: '[REDACTED]',
      cookie: '[REDACTED]',
      'x-api-key': '[REDACTED]',
      'x-portkey-api-key': '[REDACTED]',
      'content-type': 'application/json',
      'x-request-id': 'req-1',
    });
  });

  it('recursively redacts secret fields in JSON values', () => {
    expect(
      redactJsonValue({
        model: 'gpt-4o',
        apiKey: 'sk-secret',
        nested: { access_token: 'tok', safe: 'ok' },
        messages: [{ role: 'user', content: 'hello' }],
      })
    ).toEqual({
      model: 'gpt-4o',
      apiKey: '[REDACTED]',
      nested: { access_token: '[REDACTED]', safe: 'ok' },
      messages: [{ role: 'user', content: 'hello' }],
    });
  });

  it('bounds serialized debug values and marks truncation', () => {
    const value = { content: 'x'.repeat(500) };
    const result = serializeDebugValue(value, 100);
    expect(result.truncated).toBe(true);
    expect(result.value.length).toBeLessThanOrEqual(300);
    expect(JSON.parse(result.value)).toMatchObject({ truncated: true });

    const small = serializeDebugValue({ ok: true }, 100);
    expect(small).toEqual({ value: '{"ok":true}', truncated: false });
  });
});
