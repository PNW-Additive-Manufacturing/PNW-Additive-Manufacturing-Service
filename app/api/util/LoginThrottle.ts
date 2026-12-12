import "server-only";

/**
 * Slows down password guessing. Counts failed sign ins per email address and blocks further
 * attempts for a while once there are too many.
 *
 * It lives in memory, per server process: enough for one container, and it resets on a
 * restart. With several containers, move the counters to the database.
 * Known cost: someone who knows an email address can lock that account out for the length
 * of the window by failing on purpose.
 */

// 10 failures in 15 minutes is far above honest typing mistakes and far below what guessing needs.
const MAX_FAILURES = 10;
const WINDOW_IN_MS = 15 * 60 * 1000;
// Bounds the memory this map can take if someone sprays made up addresses.
const MAX_TRACKED_KEYS = 50000;

const failures = new Map<string, { count: number; windowEndsAt: number }>();

export const TOO_MANY_LOGIN_ATTEMPTS = "Too many failed sign ins. Please wait 15 minutes and try again.";

export function isLoginBlocked(key: string): boolean {
	const entry = failures.get(key);
	if (!entry) return false;
	if (Date.now() > entry.windowEndsAt) {
		failures.delete(key);
		return false;
	}
	return entry.count >= MAX_FAILURES;
}

export function recordLoginFailure(key: string): void {
	const now = Date.now();
	const entry = failures.get(key);
	if (entry && now <= entry.windowEndsAt) {
		entry.count += 1;
		return;
	}

	// Every window has the same length, so the first key of a Map (oldest insertion) is also the
	// first to expire. Dropping it keeps memory bounded. Clearing the whole map instead would let
	// someone spray made up addresses to reset the counter of the account they are guessing.
	failures.delete(key);
	if (failures.size >= MAX_TRACKED_KEYS) {
		const oldestKey = failures.keys().next().value;
		if (oldestKey !== undefined) failures.delete(oldestKey);
	}
	failures.set(key, { count: 1, windowEndsAt: now + WINDOW_IN_MS });
}

export function clearLoginFailures(key: string): void {
	failures.delete(key);
}
