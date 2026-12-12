import { endAllSessions } from "@/app/api/util/AccountHelper";
import { serveOptionalSession } from "@/app/api/util/SessionHelper";
import getConfig from "@/app/getConfig";
import { NextRequest, NextResponse } from "next/server";

const envConfig = getConfig();

/**
 * GET /user/logout
 *
 * Ends every session of the signed in account, clears the cookie and goes home.
 * It stays a GET because the profile page links to it.
 */
export async function GET(request: NextRequest) {
	// A link on another site must not be able to sign the visitor out of every device.
	if (request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.redirect(envConfig.hostURL);

	const session = await serveOptionalSession();
	if (session) await endAllSessions(session.email);

	const res = NextResponse.redirect(envConfig.hostURL);
	res.cookies.delete(envConfig.sessionCookie);
	return res;
}
