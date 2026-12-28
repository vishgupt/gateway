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

  it('redacts provider credential and config headers', () => {
    expect(
      redactHeaders({
        'x-portkey-oracle-private-key':
          '-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----',
        'x-portkey-oracle-key-passphrase': 'passphrase',
        'x-portkey-aws-access-key-id': 'AKIAEXAMPLE',
        'x-portkey-aws-secret-access-key': 'aws-secret',
        'x-portkey-aws-session-token': 'session-token',
        'x-portkey-azure-entra-client-secret': 'azure-secret',
        'x-portkey-azure-ad-token': 'azure-token',
        'x-portkey-vertex-service-account-json': '{"private_key":"secret"}',
        'x-portkey-config': '{"api_key":"secret"}',
        'x-request-id': 'req-1',
      })
    ).toEqual({
      'x-portkey-oracle-private-key': '[REDACTED]',
      'x-portkey-oracle-key-passphrase': '[REDACTED]',
      'x-portkey-aws-access-key-id': '[REDACTED]',
      'x-portkey-aws-secret-access-key': '[REDACTED]',
      'x-portkey-aws-session-token': '[REDACTED]',
      'x-portkey-azure-entra-client-secret': '[REDACTED]',
      'x-portkey-azure-ad-token': '[REDACTED]',
      'x-portkey-vertex-service-account-json': '[REDACTED]',
      'x-portkey-config': '[REDACTED]',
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

  it('redacts private keys and service-account credentials in bodies', () => {
    const redacted = redactJsonValue({
      model: 'gpt-4o',
      private_key: '-----BEGIN PRIVATE KEY-----',
      privateKey: '-----BEGIN PRIVATE KEY-----',
      private_key_id: 'key-id',
      privateKeyId: 'key-id',
      client_secret: 'client-secret',
      clientSecret: 'client-secret',
      service_account_json: {
        type: 'service_account',
        project_id: 'project-1',
        private_key_id: 'svc-key-id',
        private_key: '-----BEGIN PRIVATE KEY-----',
        client_email: 'svc@example.com',
        client_secret: 'svc-secret',
        token_uri: 'https://oauth2.example/token',
      },
      credential: { nested: 'secret' },
    }) as any;

    expect(redacted).toMatchObject({
      model: 'gpt-4o',
      private_key: '[REDACTED]',
      privateKey: '[REDACTED]',
      private_key_id: '[REDACTED]',
      privateKeyId: '[REDACTED]',
      client_secret: '[REDACTED]',
      clientSecret: '[REDACTED]',
      service_account_json: '[REDACTED]',
    });
    expect(JSON.stringify(redacted)).not.toContain('BEGIN PRIVATE KEY');
    expect(JSON.stringify(redacted)).not.toContain('svc-key-id');
  });

  it('redacts service-account field names even without a wrapper key', () => {
    const redacted = redactJsonValue({
      type: 'service_account',
      project_id: 'project-1',
      private_key_id: 'svc-key-id',
      private_key: '-----BEGIN PRIVATE KEY-----',
      client_email: 'svc@example.com',
      client_id: '123456789',
      client_secret: 'svc-secret',
      token_uri: 'https://oauth2.example/token',
    }) as any;
    expect(redacted).toMatchObject({
      type: 'service_account',
      project_id: 'project-1',
      private_key_id: '[REDACTED]',
      private_key: '[REDACTED]',
      client_email: '[REDACTED]',
      client_secret: '[REDACTED]',
      token_uri: '[REDACTED]',
    });
  });

  it('preserves ordinary token usage metadata fields', () => {
    expect(
      redactJsonValue({
        max_tokens: 256,
        maxTokens: 128,
        prompt_tokens: 12,
        promptTokens: 12,
        completion_tokens: 8,
        completionTokens: 8,
        total_tokens: 20,
        totalTokens: 20,
        input_tokens: 3,
        output_tokens: 4,
        token_count: 7,
        api_token: 'secret-token',
      })
    ).toEqual({
      max_tokens: 256,
      maxTokens: 128,
      prompt_tokens: 12,
      promptTokens: 12,
      completion_tokens: 8,
      completionTokens: 8,
      total_tokens: 20,
      totalTokens: 20,
      input_tokens: 3,
      output_tokens: 4,
      token_count: 7,
      api_token: '[REDACTED]',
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

  it('bounds huge strings and nests while still redacting secrets', () => {
    const secret = 's'.repeat(1024 * 1024);
    const result = serializeDebugValue(
      {
        api_key: secret,
        messages: [{ content: 'x'.repeat(1024 * 1024) }],
      },
      512
    );
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.value)).toBeLessThanOrEqual(512);
    expect(result.value).not.toContain(secret);
    expect(JSON.parse(result.value)).toMatchObject({ truncated: true });
  });
});
