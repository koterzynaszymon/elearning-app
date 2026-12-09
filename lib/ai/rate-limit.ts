import "server-only";

const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 8;

const hitsByUser = new Map<string, number[]>();

export type RateLimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number };

export function consumeAiQuota(userId: string, now: number = Date.now()): RateLimitDecision {
  const recent = (hitsByUser.get(userId) ?? []).filter((at) => now - at < WINDOW_MS);

  if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
    const oldest = recent[0] ?? now;
    hitsByUser.set(userId, recent);
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000)),
    };
  }

  recent.push(now);
  hitsByUser.set(userId, recent);
  return { allowed: true };
}
