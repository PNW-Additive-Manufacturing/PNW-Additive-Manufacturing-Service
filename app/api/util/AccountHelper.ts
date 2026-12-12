import db from "@/app/api/Database";
import { makeJwt } from "@/app/api/util/JwtHelper";
import { isLoginBlockedForIp, recordLoginFailureForIp, takeAccountExistsNoticeQuota, TOO_MANY_LOGIN_ATTEMPTS_FROM_IP } from "@/app/api/util/IpThrottle";
import { sendAccountExistsEmail, sendVerificationEmail } from "@/app/api/util/Mail";
import {
    correctPassword,
    hashAndSaltPassword
} from "@/app/api/util/PasswordHelper";
import getConfig from "@/app/getConfig";
import { clearLoginFailures, isLoginBlocked, recordLoginFailure, TOO_MANY_LOGIN_ATTEMPTS } from "@/app/api/util/LoginThrottle";
import { AccountPermission } from "@/app/Types/Account/Account";
import AccountServe from "@/app/Types/Account/AccountServe";
import { queryInCompleteReregistration, recordAccountInRegistrationSpan } from "@/app/Types/RegistrationSpan/RegistrationSpanServe";
import { addMinutes } from "@/app/utils/TimeUtils";
import * as crypto from "crypto";
import DOMPurify from "isomorphic-dompurify";
import { cookies } from "next/headers";
import postgres from "postgres";

const appConfig = getConfig();

// Compared against when the email has no account, so a sign in takes the same time whether
// or not the account exists. It is the hash of a random value nobody knows.
const DUMMY_PASSWORD_HASH = hashAndSaltPassword(crypto.randomBytes(16).toString("hex"));

/** A new verification link is sent at most this often for one account. */
export const VERIFICATION_EMAIL_COOLDOWN_MINUTES = 5;

/** The answer to a correct password on an account whose email is not verified yet. */
export const UNVERIFIED_LOGIN_MESSAGE = "Please verify your email first. We sent you a new link.";
/** Same, when a link went out a few minutes ago and a new mail would be too soon. */
export const UNVERIFIED_LOGIN_RECENT_MESSAGE = "Please verify your email first. We sent you a link a few minutes ago. Check your inbox, or try again in a few minutes for a new one.";

/**
 * Handles a sign up. It never creates a session: the account can be used only after its owner
 * follows the link sent to the email. What happens is not told to the caller, who gets the same
 * answer every time (the only errors are about the form itself):
 *
 * - No account: a new unverified account is made and a verification link is mailed.
 * - Unverified account: its password, name and other fields are replaced, its sessions are ended,
 *   and a fresh link is mailed. Whoever controls the inbox wins, so taking an address you do not
 *   own gains nothing. The newest sign up always owns the account and every older link stops
 *   working. When a link was mailed in the last few minutes only the mail is skipped (the
 *   cooldown stops inbox flooding), never the change, so a late sign up cannot lose to an earlier one.
 * - Verified account: nothing is created or changed; the address gets a notice that someone tried.
 *
 * The password is hashed in every case, so the time taken does not tell the cases apart, and the
 * mails are sent without waiting for the mail server.
 */
export async function createAccount(
	email: string,
	firstName: string,
	lastName: string,
	password: string,
	permission: AccountPermission,
	yearOfStudy: string,
	department: string
): Promise<void> {
	firstName = DOMPurify.sanitize(firstName.trim());
	lastName = DOMPurify.sanitize(lastName.trim());
	email = email.trim().toLowerCase();

	// TODO: Improve this LOGIC!
	if (!email.endsWith("@pnw.edu")) {
		throw new Error("Please enter your full pnw.edu email!");
	}

	let passwordError = validatePassword(password);
	if (passwordError) {
		throw new Error(passwordError);
	}

	let hash = hashAndSaltPassword(password);

	type SignupOutcome = { kind: "link"; code: string } | { kind: "already-verified" } | { kind: "link-not-mailed" };
	let outcome: SignupOutcome;
	try {
		outcome = await db.begin(async (tx): Promise<SignupOutcome> => {
			const inserted = await tx`insert into account (email, firstname, lastname, password, yearOfStudy, department, permission)
				values (${email}, ${firstName}, ${lastName}, ${hash}, ${yearOfStudy}, ${department}, ${permission})
				on conflict (email) do nothing returning email`;

			if (inserted.length === 0) {
				// The email has an account. Lock it, so two sign ups at once cannot both change it.
				const existing = (await tx`select isemailverified from account where email=${email} for update`).at(0);
				if (!existing || existing.isemailverified) return { kind: "already-verified" };

				await tx`update account set firstname=${firstName}, lastname=${lastName}, password=${hash},
					yearOfStudy=${yearOfStudy}, department=${department},
					twostepauthsecret=null, istwostepauthsecretverified=false,
					sessionversion=sessionversion + 1
					where email=${email}`;
				// Entries made under the old details are the old signup's, not this one's.
				await tx`delete from reregistrationspanentry where accountemail=${email}`;

				// A link mailed a moment ago would verify the account under the password just set, so
				// it must stop working. Inside the cooldown the code changes but no mail goes out and
				// the creation time stays, which keeps the cooldown running.
				const newestAllowed = new Date(Date.now() - VERIFICATION_EMAIL_COOLDOWN_MINUTES * 60000);
				const replacedCode = crypto.randomBytes(16).toString("hex");
				const rotated = await tx`update accountverificationcode set code=${replacedCode}
					where accountemail=${email} and createdat > ${newestAllowed} returning code`;
				if (rotated.length > 0) return { kind: "link-not-mailed" };
			}

			const code = crypto.randomBytes(16).toString("hex");
			await tx`delete from accountverificationcode where accountemail=${email}`;
			await tx`insert into accountverificationcode (accountemail, code) values (${email}, ${code})`;
			return { kind: "link", code };
		});
	} catch (e: any) {
		console.error(e);
		//throw user friendly error to client
		throw new Error("Failed to add new user!");
	}

	// Mails are not awaited (see above). Both functions log their own failures and never reject.
	if (outcome.kind === "link") {
		void sendVerificationEmail(email, outcome.code, firstName, lastName);
	} else if (outcome.kind === "already-verified" && takeAccountExistsNoticeQuota(email)) {
		void sendAccountExistsEmail(email);
	}
}

/**
 * Called once the email is proven. Puts the account in the reregistration period that is open,
 * if any, so the website does not ask for the same information again.
 */
export async function recordAccountInOpenReregistration(email: string) {
	try {
		const account = (await db`select yearofstudy, department from account where email=${email}`).at(0);
		if (!account) return;

		const reregistrationTodo = await queryInCompleteReregistration(new Date(), email);
		if (reregistrationTodo) {
			await recordAccountInRegistrationSpan(reregistrationTodo.id, email, account.yearofstudy as string, account.department as string);
		}
	}
	catch (ex) {
		console.error(`Failed to reregister new account ${email}`, ex);
	}
}

export function validatePassword(password: string) {
	if (password.length < 8) {
		return "Password must be at least 8 characters!";
	}

	if (password.length > 72) {
		return "Password too long!";
	}

	return null;
}

/**
 * ip is the client address from getClientIp. Failed attempts are counted against the email and
 * against the address; either one reaching its limit blocks the attempt before any lookup.
 */
export async function attemptLogin(email: string, password: string, ip: string) {
	email = email.trim().toLowerCase();

	if (isLoginBlockedForIp(ip)) throw new Error(TOO_MANY_LOGIN_ATTEMPTS_FROM_IP);
	if (isLoginBlocked(email)) throw new Error(TOO_MANY_LOGIN_ATTEMPTS);

	let res: postgres.RowList<postgres.Row[]>;
	try {
		res =
			await db`select password, permission, firstname, lastname, isemailverified, isBanned from account where email=${email}`;
	} catch (e) {
		console.error(e);
		throw new Error("Error: Failed to access database!");
	}

	if (res.count === 0) {
		correctPassword(password, DUMMY_PASSWORD_HASH);
		recordLoginFailure(email);
		recordLoginFailureForIp(ip);
		throw new Error("We couldn't log you in. Please check your email and password and try again.");
	}

	let hash = res[0].password as string;
	let permission = res[0].permission as AccountPermission;
	let firstname = res[0].firstname as string;
	let lastname = res[0].lastname as string;
	let isemailverified = res[0].isemailverified as boolean;
	let isBanned = res[0].isbanned as boolean;

	/* Because bcrypt ALWAYS uses 60 character long hashes and 
	   our database schema forces all password hashes to be 64 characters (padding with spaces if necessary),
	   I need to only take the first 60 characters of the hash from the database
	   to ensure that correct passwords will be accepted by the bcrypt compareSync function.
	*/
	hash = hash.substring(0, 60);

	let passwordCorrect = correctPassword(password, hash);

	if (!passwordCorrect) {
		recordLoginFailure(email);
		recordLoginFailureForIp(ip);
		throw new Error("We couldn't log you in. Please check your email and password and try again.");
	}

	clearLoginFailures(email);

	// A banned account gets no new session. Sessions it already holds are refused by the serve*
	// helpers, which read the ban flag from the database.
	if (isBanned) throw new Error("Your access to this service has been revoked.");

	// No session before the email is proven. The right password proves nothing about the inbox,
	// so send a new link (at most once every few minutes) and stop here.
	if (!isemailverified) {
		let mailedNow = true;
		try {
			const code = await AccountServe.issueVerificationCode(email, VERIFICATION_EMAIL_COOLDOWN_MINUTES);
			if (code) void sendVerificationEmail(email, code, firstname, lastname);
			else mailedNow = false;
		} catch (e) {
			console.error(`[ACCOUNT] Failed to issue a verification link for ${email}:`, e);
		}
		if (!mailedNow) throw new Error(UNVERIFIED_LOGIN_RECENT_MESSAGE);
		throw new Error(UNVERIFIED_LOGIN_MESSAGE);
	}

	return await login(email, permission, firstname, lastname, isemailverified, isBanned);
}

export async function checkIfPasswordCorrect(
	email: string,
	plaintextPassword: string
) {
	let res: postgres.RowList<postgres.Row[]>;
	try {
		res = await db`select password from account where email=${email}`;
	} catch (e) {
		console.error(e);
		throw new Error("Error: Failed to access database!");
	}

	if (res.count === 0) {
		throw new Error(`No user exists with email ${email}!`);
	}

	let hash = res[0].password as string;

	/* Because bcrypt ALWAYS uses 60 character long hashes and 
	   our database schema forces all password hashes to be 64 characters (padding with spaces if necessary),
	   I need to only take the first 60 characters of the hash from the database
	   to ensure that correct passwords will be accepted by the bcrypt compareSync function.
	*/
	hash = hash.substring(0, 60);

	return correctPassword(plaintextPassword, hash);
}

export async function login(
	email: string,
	permission: AccountPermission,
	firstname: string,
	lastname: string,
	isemailverified: boolean,
	isBanned: boolean,
	expireDate?: Date
) {
	// The token copies the account's session version. Raising the version (endAllSessions)
	// ends every token made before.
	const versionRow = (await db`select sessionversion from account where email=${email}`).at(0);

	let token = await makeJwt(
		email,
		permission,
		firstname,
		lastname,
		isemailverified,
		isBanned,
		expireDate,
		(versionRow?.sessionversion as number | undefined) ?? 0
	);

	return token;
}

/**
 * Ends every session of an account, on every device. Called on sign out and whenever the
 * password changes. The caller issues a fresh token afterwards if the user should stay signed in.
 */
export async function endAllSessions(email: string) {
	await db`update account set sessionversion = sessionversion + 1 where email=${email}`;
}

/**
 * The one place that says how the session cookie is protected. Every code path that sets the
 * cookie must use it; a cookie set without these options can be read by page scripts.
 */
export function sessionCookieOptions() {
	return {
		httpOnly: true, // cannot be read by client side JavaScript
		sameSite: "lax" as const, // not sent on requests started by other sites, except plain links
		expires: addMinutes(new Date(), 10080),
		secure: appConfig.sessionCookieSecure // true in production, false in development
	};
}

export function setSessionTokenCookie(token: string)
{
	//session cookie cannot be accessed via client-side javascript, making this safer than
	//just returning the token via JSON response.
	cookies().set(appConfig.sessionCookie, token, sessionCookieOptions());
}