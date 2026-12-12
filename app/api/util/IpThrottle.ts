import "server-only";

import getConfig from "@/app/getConfig";
import { isIP } from "net";

/**
 * Limits per client address, and a small per-key cooldown helper.
 *
 * Like LoginThrottle.ts it lives in memory, per server process: enough for one container, and
 * it resets on a restart. With several containers, move the counters to the database.
 *
 * Behind a shared network (a campus, a lab) many honest people can come from one address, so the
 * limits are set well above what one person does.
 */

const envConfig = getConfig();

/** Counts events per key inside a fixed window and says when a key has reached the limit. */
class WindowCounter {
	private readonly entries = new Map<string, { count: number; windowEndsAt: number }>();

	constructor(
		private readonly max: number,
		private readonly windowInMs: number,
		// Bounds the memory this map can take if someone sprays made up keys.
		private readonly maxTrackedKeys: number
	) { }

	isBlocked(key: string): boolean {
		const entry = this.entries.get(key);
		if (!entry) return false;
		if (Date.now() > entry.windowEndsAt) {
			this.entries.delete(key);
			return false;
		}
		return entry.count >= this.max;
	}

	record(key: string): void {
		const now = Date.now();
		const entry = this.entries.get(key);
		if (entry && now <= entry.windowEndsAt) {
			entry.count += 1;
			return;
		}

		// Every window of one counter has the same length, so the first key of a Map (oldest
		// insertion) is also the first to expire. Dropping it keeps memory bounded without
		// letting someone reset a counter by flooding the map with other keys.
		this.entries.delete(key);
		if (this.entries.size >= this.maxTrackedKeys) {
			const oldestKey = this.entries.keys().next().value;
			if (oldestKey !== undefined) this.entries.delete(oldestKey);
		}
		this.entries.set(key, { count: 1, windowEndsAt: now + this.windowInMs });
	}

	/** Counts one event and returns true, or returns false (counting nothing) when the limit is reached. */
	tryTake(key: string): boolean {
		if (this.isBlocked(key)) return false;
		this.record(key);
		return true;
	}
}

const MAX_TRACKED_KEYS = 50000;
const FIFTEEN_MINUTES = 15 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

// Failed sign ins per address. A success does not clear it: one valid account on a shared
// address must not wipe the count of someone guessing other accounts from the same address.
const loginFailuresByIp = new WindowCounter(envConfig.loginIpMaxFailures, FIFTEEN_MINUTES, MAX_TRACKED_KEYS);
// Sign up and password reset requests per address. Every one can cause a mail to be sent.
const signupByIp = new WindowCounter(envConfig.mailRequestsPerIpPerHour, ONE_HOUR, MAX_TRACKED_KEYS);
const resetByIp = new WindowCounter(envConfig.mailRequestsPerIpPerHour, ONE_HOUR, MAX_TRACKED_KEYS);
// At most one "someone tried to use your email" notice per address every five minutes.
const accountExistsNoticeByEmail = new WindowCounter(1, 5 * 60 * 1000, MAX_TRACKED_KEYS);

export const TOO_MANY_LOGIN_ATTEMPTS_FROM_IP = "Too many failed sign ins from your network. Please wait 15 minutes and try again.";
export const TOO_MANY_REQUESTS_FROM_IP = "Too many requests from your network. Please try again later.";

export function isLoginBlockedForIp(ip: string): boolean {
	return loginFailuresByIp.isBlocked(ip);
}

export function recordLoginFailureForIp(ip: string): void {
	loginFailuresByIp.record(ip);
}

/** Counts a sign up request. Returns false when this address made too many of them. */
export function takeSignupQuota(ip: string): boolean {
	return signupByIp.tryTake(ip);
}

/** Counts a password reset request. Returns false when this address made too many of them. */
export function takeResetQuota(ip: string): boolean {
	return resetByIp.tryTake(ip);
}

/** Returns true when a notice mail to this address may go out now, and counts it. */
export function takeAccountExistsNoticeQuota(email: string): boolean {
	return accountExistsNoticeByEmail.tryTake(email);
}

type HeaderReader = { get(name: string): string | null };

const UNKNOWN_CLIENT = "unknown-client";

/**
 * Turns an address into the key that is counted. Someone on IPv6 holds a whole /64, so counting
 * single IPv6 addresses would let them dodge the limit by changing the last half.
 */
function normalizeIp(address: string): string | null {
	let ip = address.trim();
	// IPv4 written inside IPv6 ("::ffff:1.2.3.4")
	if (ip.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4) ip = ip.slice(7);

	const kind = isIP(ip);
	if (kind === 4) return ip;
	if (kind !== 6) return null;

	// Expand "::" and keep the first four groups (the /64 prefix).
	const [head, tail] = ip.split("::");
	const headGroups = head ? head.split(":") : [];
	const tailGroups = tail !== undefined && tail !== "" ? tail.split(":") : [];
	const missing = tail === undefined ? 0 : 8 - headGroups.length - tailGroups.length;
	const groups = [...headGroups, ...Array(Math.max(missing, 0)).fill("0"), ...tailGroups];
	return groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/**
 * The address of the browser, as far as it can be known.
 *
 * The app runs behind a reverse proxy (Coolify/Traefik) that appends the address it saw to
 * X-Forwarded-For. A caller can put anything before that, so only the entry the trusted proxy
 * added can be believed: the one at position (length - TRUSTED_PROXY_HOPS). With 0 hops there
 * is no trusted proxy and the header is ignored. Falls back to X-Real-IP, then to one shared bucket.
 */
export function getClientIp(headers: HeaderReader): string {
	if (envConfig.trustCloudflareConnectingIp) {
		const ip = normalizeIp(headers.get("cf-connecting-ip") ?? "");
		if (ip) return ip;
	}

	const hops = envConfig.trustedProxyHops;

	if (hops > 0) {
		const forwarded = (headers.get("x-forwarded-for") ?? "")
			.split(",")
			.map((entry) => entry.trim())
			.filter((entry) => entry !== "");
		const index = forwarded.length - hops;
		if (index >= 0) {
			const ip = normalizeIp(forwarded[index]);
			if (ip) return ip;
		}

		const realIp = headers.get("x-real-ip");
		if (realIp) {
			const ip = normalizeIp(realIp);
			if (ip) return ip;
		}
	}

	return UNKNOWN_CLIENT;
}
