//Using jose instead of jsonwebtoken because the NextJS Edge runtime used in middleware file
//does not support most NodeJS API, such as crypto (that jsonwebtoken uses) in order to increase
//performance.
//Jose was made without depending on NodeJS API so it can be used in NextJS Edge runtime
//and also comes with optional encryption

import * as jose from "jose";

// Only signing lives here. Reading a token is done in SessionToken.ts, and server code must go
// through the serve* helpers in SessionHelper.ts: the role and ban flag inside a token are a
// snapshot and are never trusted.

export async function makeJwt(
	email: string,
	permission: string,
	firstname: string,
	lastname: string,
	isemailverified: boolean,
	isbanned: boolean,
	expireDate?: Date,
	sessionVersion: number = 0
) {
	return await new jose.SignJWT({
		email,
		permission,
		firstname,
		lastname,
		isbanned,
		isemailverified: isemailverified,
		// Session version: see Account.SessionVersion and SessionHelper.ts.
		sv: sessionVersion
	})
		.setProtectedHeader({ alg: "HS512" })
		.setIssuedAt()
		.setExpirationTime(expireDate ?? "7d")
		.sign(new TextEncoder().encode(process.env.JWT_SECRET!));
}
