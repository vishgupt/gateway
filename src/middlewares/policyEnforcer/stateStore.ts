export interface PolicyStateStore {
  consumeRequest(
    key: string,
    opts: { limit: number; windowMs: number }
  ): Promise<{ allowed: boolean; retryAfterMs?: number }>;
  peekTokens(
    key: string,
    opts: { limit: number; windowMs: number }
  ): Promise<{ allowed: boolean; retryAfterMs?: number }>;
  addTokens(
    key: string,
    tokens: number,
    opts: { limit: number; windowMs: number }
  ): Promise<void>;
  getSpend(key: string, windowStartMs: number): Promise<number>;
  addSpend(
    key: string,
    amount: number,
    windowStartMs: number,
    ttlMs: number
  ): Promise<void>;
}
