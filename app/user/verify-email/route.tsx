import { AccountEmailVerification, AccountPermission, IsVerificationCodeExpired } from "@/app/Types/Account/Account";
import db from "@/app/api/Database";
import { login, recordAccountInOpenReregistration, sessionCookieOptions } from "@/app/api/util/AccountHelper";
import getConfig from "@/app/getConfig";
import { NextRequest, NextResponse } from "next/server";

const envConfig = getConfig();

// What randomBytes(16).toString("hex") makes. Anything else cannot be a code, so it is not looked up.
const VERIFICATION_CODE_PATTERN = /^[0-9a-f]{32}$/;

/**
 * The link in the verification mail. Following it proves the person controls the inbox, so
 * confirming it marks the account verified and signs them in; no session exists before this point.
 *
 * Opening the link (GET) only shows a button and changes nothing. Mail gateways and link scanners
 * open links before the person does, and that must not verify the account or burn the code. The
 * button sends the code back (POST), which does the work. The code works once: it is removed in
 * the same step that reads it.
 */
export async function GET(request: NextRequest) {
	const verificationToken = request.nextUrl.searchParams.get("token");
	if (verificationToken == null || !VERIFICATION_CODE_PATTERN.test(verificationToken)) {
		return NextResponse.redirect(envConfig.joinHostURL("/not-found"));
	}

	const codeRow = (await db`SELECT accountemail, createdat, code FROM accountverificationcode WHERE code=${verificationToken}`).at(0);
	if (codeRow == undefined || isExpired(codeRow)) {
		return NextResponse.redirect(envConfig.joinHostURL("/user/not-verified"));
	}

	// The token is 32 hex characters (checked above), so it is safe to put in the page as it is.
	const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Confirm your email</title></head>
<body style="font-family: Helvetica, Arial, sans-serif; color: rgb(64, 64, 64); max-width: 32rem; margin: 4rem auto; padding: 0 1rem;">
<h1 style="font-weight: 300;"><span style="color: #b1810b;">PNW</span> Additive Manufacturing Lab</h1>
<p>Confirm that you want to finish creating your account.</p>
<form method="post" action="/user/verify-email/">
<input type="hidden" name="token" value="${verificationToken}">
<button type="submit" style="border-radius: 5px; padding: 12px 19px; border: none; background-color: #2b2b2b; color: white; font-size: small; font-weight: 500; cursor: pointer;">Confirm my email</button>
</form>
<p style="font-size: small;">If you did not try to create an account, close this page and ignore the email.</p>
</body>
</html>`;

	return new NextResponse(html, {
		headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
	});
}

export async function POST(request: NextRequest) {
	// Only this site's own page may send the code. A form on another site cannot.
	if (request.headers.get("origin") !== new URL(envConfig.hostURL).origin) {
		return new NextResponse(null, { status: 403 });
	}

	const form = await request.formData();
	const verificationToken = form.get("token");
	if (typeof verificationToken !== "string" || !VERIFICATION_CODE_PATTERN.test(verificationToken)) {
		return redirectAfterPost("/not-found");
	}

	const account = await db.begin(async (tx) => {
		const codeRow = (await tx`DELETE FROM accountverificationcode WHERE code=${verificationToken} RETURNING accountemail, createdat, code`).at(0);
		if (codeRow == undefined || isExpired(codeRow)) return null;

		// The session version goes up so that any session made while the account was unverified
		// (before this change, sign up signed people in) ends here instead of becoming a verified one.
		return (await tx`UPDATE account SET isemailverified=true, sessionversion=sessionversion + 1 WHERE email=${codeRow.accountemail as string}
			RETURNING email, permission, firstname, lastname, isbanned`).at(0) ?? null;
	});

	// Unknown, used or expired code.
	if (account == null) return redirectAfterPost("/user/not-verified");

	// The email is verified, but a banned account gets no new session.
	if (account.isbanned) return redirectAfterPost("/user/login");

	await recordAccountInOpenReregistration(account.email as string);

	const token = await login(
		account.email as string,
		account.permission as AccountPermission,
		account.firstname as string,
		account.lastname as string,
		true,
		false
	);

	const response = redirectAfterPost("/dashboard/user");
	response.cookies.set(envConfig.sessionCookie, token, sessionCookieOptions());
	return response;
}

function isExpired(codeRow: Record<string, any>): boolean {
	const verificationEntry: AccountEmailVerification = {
		accountEmail: codeRow.accountemail as string,
		createdAt: codeRow.createdat as Date,
		code: codeRow.code as string
	};
	return IsVerificationCodeExpired(verificationEntry, envConfig.emailVerificationExpirationMinutes);
}

// 303 makes the browser load the next page with GET instead of sending the form again.
function redirectAfterPost(path: string): NextResponse {
	return NextResponse.redirect(envConfig.joinHostURL(path), 303);
}
