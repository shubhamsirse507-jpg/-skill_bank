/**
 * Simple in-memory sliding-window rate limiter for Socket.IO and HTTP call actions.
 */
class SlidingWindowRateLimiter {
  constructor() {
    this.buckets = new Map();
  }

  /**
   * Record an action for key and return { allowed, remaining, retryAfterMs }.
   */
  consume(key, maxAttempts = 20, windowMs = 60_000) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= maxAttempts) {
      const oldest = timestamps[0];
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: Math.max(0, oldest + windowMs - now),
      };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);

    return {
      allowed: true,
      remaining: maxAttempts - timestamps.length,
      retryAfterMs: 0,
    };
  }
}

export const callRateLimiter = new SlidingWindowRateLimiter();
