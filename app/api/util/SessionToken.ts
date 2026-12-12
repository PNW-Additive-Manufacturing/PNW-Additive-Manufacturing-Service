import "server-only";

import { AccountPermission } from "@/app/Types/Account/Account";
import getConfig from "@/app/getConfig";
import * as jose from "jose";
import { cookies } from "next/headers";
import { z } from "zod";

const appConfig = getConfig();

/**
 * What a session token says about its holder.
 *
 * A valid signature proves who signed in, and nothing more. The role, the ban flag and the
 * verified flag inside it are a snapshot from sign in time and may be up to 7 days old.
 * Server code must not decide anything from them: use the serve* helpers in SessionHelper.ts,
 * which read those values from the database. Only middleware, which cannot reach the
 * database, reads the token directly, and only as a first filter.
 */
export interface SessionToken {
	email: string;
	permission: AccountPermission;
	firstname: string;
	lastname: string;
	isemailverified: boolean;
	isBanned: boolean;
	jwt_expire_date: Date;
	/** Counter copied from Account.SessionVersion at sign in. 0 for tokens made before it existed. */
	sessionVersion: number;
}

const SessionTokenSchema = z.object({
	email: z.string().email(),
	permission: z.nativeEnum(AccountPermission),
	firstname: z.string(),
	lastname: z.string(),
	isemailverified: z.boolean(),
	isbanned: z.boolean(),
	sv: z.number().int().optional()
});

/** Reads and verifies the session cookie. Returns null when it is missing, expired or forged. */
export async function readSessionToken(): Promise<SessionToken | null> {
	const cookie = cookies().get(appConfig.sessionCookie);
	if (!cookie) return null;

	try {
		const jwt = await jose.jwtVerify(
			cookie.value,
			new TextEncoder().encode(process.env.JWT_SECRET!),
			{ algorithms: ["HS512"] }
		);

		const parsedPayload = SessionTokenSchema.safeParse(jwt.payload);
		if (!parsedPayload.success) return null;

		return {
			email: parsedPayload.data.email,
			permission: parsedPayload.data.permission,
			firstname: parsedPayload.data.firstname,
			lastname: parsedPayload.data.lastname,
			isemailverified: parsedPayload.data.isemailverified,
			isBanned: parsedPayload.data.isbanned,
			jwt_expire_date: new Date((jwt.payload.exp ?? 0) * 1000),
			sessionVersion: parsedPayload.data.sv ?? 0
		};
	} catch (e: any) {
		console.error("Invalid session token:", e.message);
		return null;
	}
}
