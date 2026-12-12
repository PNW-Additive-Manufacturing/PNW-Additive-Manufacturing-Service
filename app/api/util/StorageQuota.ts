import "server-only";
import postgres from "postgres";

const BYTES_PER_MB = 1024 * 1024;
const DEFAULT_QUOTA_MB = 1024;

/**
 * How much model data one account may keep stored, in bytes.
 * Read from MODEL_STORAGE_QUOTA_MB (in MiB). A missing, empty, non-numeric, zero or negative
 * value falls back to the default of 1024 MiB (1 GB), so a typo can never lock everybody out.
 */
export function getStorageQuotaBytes(): number {
	const raw = process.env["MODEL_STORAGE_QUOTA_MB"]?.trim();
	let megabytes = DEFAULT_QUOTA_MB;

	if (raw && /^\d+(\.\d+)?$/.test(raw)) {
		const parsed = Number(raw);
		if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1024 * 1024 * 1024) megabytes = parsed;
	}

	return Math.floor(megabytes * BYTES_PER_MB);
}

/** The quota as customers read it, e.g. "1 GB" or "500 MB". */
export function formatStorageQuota(quotaBytes = getStorageQuotaBytes()): string {
	const megabytes = quotaBytes / BYTES_PER_MB;
	if (megabytes >= 1024) return `${parseFloat((megabytes / 1024).toFixed(2))} GB`;
	return `${parseFloat(megabytes.toFixed(2))} MB`;
}

/**
 * The size in bytes of the model files an account has stored. Purged models are not counted,
 * because their files are gone. The size comes from Model.FileSizeInBytes, which submitOrder
 * writes from the uploaded file, so no disk access is needed.
 */
export async function getStoredModelBytes(sql: postgres.Sql<{}>, ownerEmail: string): Promise<number> {
	const rows = await sql`SELECT COALESCE(SUM(FileSizeInBytes), 0) AS total FROM Model WHERE OwnerEmail=${ownerEmail} AND NOT IsPurged`;
	return Number(rows[0].total);
}

/**
 * Checks whether an account can store `incomingBytes` more. Call it INSIDE a transaction
 * (db.begin) and before anything is inserted or written.
 *
 * It first takes a transaction-scoped advisory lock keyed on the account, so a second
 * submission by the same account waits until the first one has committed and then counts the
 * first one's files. That means two concurrent submissions cannot both pass the check, and
 * there is no overshoot. The lock is released automatically at commit or rollback.
 * Other accounts use other lock keys and are never blocked. A hash collision between two
 * accounts only makes them wait for each other briefly.
 *
 * Returns an error message for the customer, or null when the upload fits.
 */
export async function checkStorageQuota(sql: postgres.Sql<{}>, ownerEmail: string, incomingBytes: number): Promise<string | null> {
	await sql`SELECT pg_advisory_xact_lock(hashtext(${"model-storage:" + ownerEmail}))`;

	const quotaBytes = getStorageQuotaBytes();
	const usedBytes = await getStoredModelBytes(sql, ownerEmail);

	if (usedBytes + incomingBytes <= quotaBytes) return null;

	return `This upload would exceed your ${formatStorageQuota(quotaBytes)} storage limit. Cancel or wait for old orders to finish to free space.`;
}
