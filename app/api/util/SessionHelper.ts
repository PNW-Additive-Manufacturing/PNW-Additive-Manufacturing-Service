import "server-only";

import { AccountPermission } from "@/app/Types/Account/Account";
import db from "@/app/api/Database";
import { z } from "zod";
import { readSessionToken } from "./SessionToken";

export interface SessionUser {
	email: string;
	permission: AccountPermission;
	firstname: string;
	lastname: string;
	isemailverified: boolean;
	jwt_expire_date: Date;
	isBanned: boolean;
}

export const SessionUserSchema = z.object({
	email: z.string().email(),
	permission: z.nativeEnum(AccountPermission),
	firstname: z.string(),
	lastname: z.string(),
	isemailverified: z.boolean(),
	isbanned: z.boolean()
});

/**
 * Reads the session cookie and checks it against the account it names.
 *
 * The token only proves who signed in. Role, ban flag and verified flag come from the
 * database on every call, so a demotion, a ban or a deleted account takes effect at once
 * instead of after the token's 7 days. A token whose session version is not the account's
 * current one was ended by a sign out or a password change.
 *
 * @internal Use serveSession, serveRequiredSession, or serveOptionalSession instead
 */
async function readSessionCookie(): Promise<SessionUser | null> {
	const token = await readSessionToken();
	if (!token) return null;

	const account = (await db`
		SELECT firstname, lastname, permission, isemailverified, isbanned, sessionversion
		FROM account WHERE email=${token.email}`).at(0);
	if (!account) return null;
	if ((account.sessionversion as number) !== token.sessionVersion) return null;

	return {
		email: token.email,
		permission: account.permission as AccountPermission,
		firstname: account.firstname as string,
		lastname: account.lastname as string,
		isemailverified: account.isemailverified as boolean,
		isBanned: account.isbanned as boolean,
		jwt_expire_date: token.jwt_expire_date
	};
}

/**
 * Get current session - returns null if not authenticated
 * Safe version that doesn't throw
 */
export async function serveOptionalSession(): Promise<SessionUser | null> {
	return await readSessionCookie();
}

/**
 * Get current session - throws if not authenticated
 * Use this to guard protected endpoints
 */
export async function serveSession(): Promise<SessionUser> {
	const session = await readSessionCookie();
	if (!session) {
		throw new Error("Unauthorized: No valid session");
	}
	return session;
}

/**
 * Get current session with permission check
 * Throws if:
 * - Not authenticated
 * - Permission level insufficient (if provided)
 * - Account is banned
 */
export async function serveRequiredSession(
	requiredPermission?: AccountPermission
): Promise<SessionUser> {
	const session = await serveSession();

	// Check if banned
	if (session.isBanned) {
		throw new Error("Forbidden: Account is banned");
	}

	// Check permission if specified
	if (requiredPermission) {
		const permissionHierarchy = {
			[AccountPermission.User]: 0,
			[AccountPermission.Maintainer]: 1,
			[AccountPermission.Admin]: 2
		};

		const userLevel = permissionHierarchy[session.permission];
		const requiredLevel = permissionHierarchy[requiredPermission];

		if (userLevel < requiredLevel) {
			throw new Error(
				`Forbidden: Insufficient permissions. Required: ${requiredPermission}, Got: ${session.permission}`
			);
		}
	}

	return session;
}

/**
 * Get current session - requires email verification
 * Throws if not authenticated or email not verified
 */
export async function serveVerifiedSession(): Promise<SessionUser> {
	const session = await serveRequiredSession();

	if (!session.isemailverified) {
		throw new Error("Forbidden: Email verification required");
	}

	return session;
}

/**
 * Get current session - admin only
 * Convenience wrapper for serveRequiredSession(Admin)
 */
export async function serveAdminSession(): Promise<SessionUser> {
	return await serveRequiredSession(AccountPermission.Admin);
}

/**
 * Get current session - maintainer or higher
 * Convenience wrapper for serveRequiredSession(Maintainer)
 */
export async function serveMaintainerSession(): Promise<SessionUser> {
	return await serveRequiredSession(AccountPermission.Maintainer);
}
