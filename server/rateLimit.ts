export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  maxBuckets?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface BucketEntry {
  timestamps: number[];
  lastSeen: number;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxBuckets: number;

  constructor(config: RateLimitConfig) {
    this.windowMs = config.windowMs;
    this.maxRequests = config.maxRequests;
    this.maxBuckets = config.maxBuckets ?? 10_000;
  }

  public check(key: string, nowMs = Date.now()): RateLimitResult {
    const windowStart = nowMs - this.windowMs;

    if (this.buckets.size >= this.maxBuckets && !this.buckets.has(key)) {
      this.prune(windowStart);
    }

    const entry = this.buckets.get(key) ?? { timestamps: [], lastSeen: nowMs };
    entry.timestamps = entry.timestamps.filter((ts) => ts > windowStart);
    entry.lastSeen = nowMs;

    if (entry.timestamps.length >= this.maxRequests) {
      const oldestInWindow = entry.timestamps[0] ?? nowMs;
      const retryAfterMs = Math.max(1000, oldestInWindow + this.windowMs - nowMs);
      this.buckets.set(key, entry);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    entry.timestamps.push(nowMs);
    this.buckets.set(key, entry);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - entry.timestamps.length),
      retryAfterSeconds: 0,
    };
  }

  public reset(): void {
    this.buckets.clear();
  }

  private prune(windowStart: number): void {
    for (const [k, v] of this.buckets.entries()) {
      if (v.lastSeen <= windowStart) {
        this.buckets.delete(k);
      }
    }
    if (this.buckets.size >= this.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey) {
        this.buckets.delete(oldestKey);
      }
    }
  }
}
