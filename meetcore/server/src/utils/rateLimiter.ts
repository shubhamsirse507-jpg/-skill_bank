interface RateCheckResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

/**
 * Sliding-window in-memory rate limiter with periodic stale bucket pruning.
 */
class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private cleanupTimer: NodeJS.Timeout;

  constructor() {
    this.cleanupTimer = setInterval(() => this.pruneExpired(), 120_000);
    this.cleanupTimer.unref();
  }

  consume(key: string, maxRequests: number, windowMs: number): RateCheckResult {
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      const oldest = recent[0];
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: Math.max(0, oldest + windowMs - now),
      };
    }

    recent.push(now);
    this.buckets.set(key, recent);

    return {
      allowed: true,
      remaining: maxRequests - recent.length,
      retryAfterMs: 0,
    };
  }

  private pruneExpired(): void {
    const staleBefore = Date.now() - 300_000;
    for (const [key, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((ts) => ts > staleBefore);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, active);
      }
    }
  }
}

export const rateLimiter = new SlidingWindowRateLimiter();
