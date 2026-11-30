import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Small in-memory sliding-window limiter. One instance per action.
 *
 * In-memory is enough for the single API container this project runs; with more
 * than one instance it would need Redis. Unlike the old AI limiter it never
 * wipes the whole map when it grows (that reset everyone's limits at once):
 * it drops only keys whose window has passed.
 */
export class RateLimiter {
	private readonly hits = new Map<string, number[]>();
	private lastSweep = Date.now();

	constructor(
		private readonly max: number,
		private readonly windowMs: number,
		private readonly message = 'Too many requests, please try again later',
	) {}

	/** Records one hit for `key`; returns false when the key is over its limit. */
	public hit(key: string): boolean {
		const now = Date.now();
		this.sweep(now);
		const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
		if (recent.length >= this.max) {
			this.hits.set(key, recent);
			return false;
		}
		recent.push(now);
		this.hits.set(key, recent);
		return true;
	}

	/** Same as hit(), but throws HTTP 429 when over the limit. */
	public consume(key: string): void {
		if (!this.hit(key)) throw new HttpException(this.message, HttpStatus.TOO_MANY_REQUESTS);
	}

	/** Forget a key, e.g. after a successful login. */
	public reset(key: string): void {
		this.hits.delete(key);
	}

	private sweep(now: number) {
		if (now - this.lastSweep < this.windowMs && this.hits.size < 50_000) return;
		this.lastSweep = now;
		for (const [key, times] of this.hits) {
			if (!times.length || now - times[times.length - 1] >= this.windowMs) this.hits.delete(key);
		}
	}
}

/**
 * Client IP behind the reverse proxy. Caddy (and Render) append the real peer
 * address as the LAST X-Forwarded-For entry; anything before it is whatever the
 * client chose to send, so only the last entry can be trusted. Set TRUST_PROXY=0
 * when the API is exposed directly, to ignore the header entirely.
 */
export const clientIp = (req: any): string => {
	const trustProxy = process.env.TRUST_PROXY !== '0';
	const xff = req?.headers?.['x-forwarded-for'];
	if (trustProxy && xff) {
		const parts = String(Array.isArray(xff) ? xff.join(',') : xff)
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		if (parts.length) return parts[parts.length - 1];
	}
	return String(req?.socket?.remoteAddress ?? req?.ip ?? 'unknown');
};
