"use server";

import db from "@/app/api/Database";
import { attemptLogin, checkIfPasswordCorrect, createAccount, endAllSessions, login, setSessionTokenCookie, validatePassword, VERIFICATION_EMAIL_COOLDOWN_MINUTES } from "@/app/api/util/AccountHelper";
import { getClientIp, takeResetQuota, takeSignupQuota, TOO_MANY_REQUESTS_FROM_IP } from "@/app/api/util/IpThrottle";
import { serveAdminSession, serveOptionalSession, serveRequiredSession } from "@/app/api/util/SessionHelper";
import getConfig from "@/app/getConfig";
import { AccountPermission, SignupResult } from "@/app/Types/Account/Account";
import AccountServe, { makeTransactionPDF } from "@/app/Types/Account/AccountServe";
import { WalletTransaction, WalletTransactionPaymentMethod, WalletTransactionStatus } from "@/app/Types/Account/Wallet";
import { dollarsToCents } from "@/app/utils/MathUtils";
import { addMinutes } from "@/app/utils/TimeUtils";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { APIData, resAttemptAsync, resError, resOk, resOkData, UserFacingError } from "../APIResponse";
import { fundsAdded, sendEmail, sendVerificationEmail } from "../util/Mail";
import { hashAndSaltPassword } from "../util/PasswordHelper";
import ActionResponse, { ActionResponsePayload } from "./ActionResponse";

const envConfig = getConfig();

/**
 * Returns the path to go to after sign in, or null when the wanted address is not on this site.
 * Checking that the address starts with the site's URL is not enough: http://SITE@evil.example
 * starts with it and leads to evil.example. So the address is parsed, its origin is compared,
 * and only its path is used.
 */
function sameSitePath(wanted: string | null): string | null {
	if (!wanted) return null;
	try {
		const site = new URL(envConfig.hostURL);
		const target = new URL(wanted, site);
		if (target.origin !== site.origin) return null;
		const path = target.pathname + target.search + target.hash;
		// Dot segments can leave a path that begins with two slashes ("/.//evil.example"), which a
		// browser reads as another site. Only a path that begins with exactly one slash is used.
		if (!path.startsWith("/") || path.startsWith("//")) return null;
		return path;
	} catch {
		return null;
	}
}

export async function tryLogin(prevState: string, formData: FormData) {
	try {
		const token = await attemptLogin((formData.get("email") as string).toLowerCase(), formData.get("password") as string, getClientIp(headers()));

		setSessionTokenCookie(token);

		revalidatePath("/");
	} catch (e: any) {
		//e must be any because Typescript is stupid when it comes to try catch
		return (e as Error).message;
	}

	const pathOnThisSite = sameSitePath(formData.get("redirect") as string | null);
	if (pathOnThisSite) redirect(pathOnThisSite);

	redirect("/");
}

const createAccountSchema = z.object({
	email: z.string().email().toLowerCase(),
	firstName: z.string(),
	lastName: z.string(),
	password: z.string(),
	yearOfStudy: z.string(),
	department: z.string()
});
export async function tryCreateAccount(prevState: SignupResult, formData: FormData): Promise<SignupResult> {
	const parsedData = createAccountSchema.safeParse({
		email: formData.get("email"),
		firstName: formData.get("firstname"),
		lastName: formData.get("lastname"),
		password: formData.get("password"),
		yearOfStudy: formData.get("year-of-study"),
		department: formData.get("department")
	});
	if (!parsedData.success) return { status: "error", message: `Schema Failed: ${parsedData.error}` };

	//if password does not match confirm password, send back error
	if (
		(formData.get("password") as string) !==
		(formData.get("confirm-password") as string)
	) {
		return { status: "error", message: "Password in field does not match Check Password field" };
	}

	// Every sign up can send a mail, so each address gets only a few an hour.
	if (!takeSignupQuota(getClientIp(headers()))) {
		return { status: "error", message: TOO_MANY_REQUESTS_FROM_IP };
	}

	try {
		// No session is created here. The account can be used after the link in the mail is followed.
		await createAccount(
			parsedData.data.email,
			parsedData.data.firstName,
			parsedData.data.lastName,
			parsedData.data.password,
			AccountPermission.User,
			parsedData.data.yearOfStudy,
			parsedData.data.department
		);
	} catch (e: any) {
		//e must be any because Typescript is stupid when it comes to try catch
		return { status: "error", message: (e as Error).message };
	}

	// The same answer whether the address was new, unverified or already has an account.
	return { status: "sent", message: "Check your email to finish creating your account." };
}

export async function logout() {
	// Deleting the cookie alone leaves the token usable by anyone who copied it.
	const session = await serveOptionalSession();
	if (session) await endAllSessions(session.email);

	cookies().delete(envConfig.sessionCookie);
}

export async function changePermission(formData: FormData): Promise<APIData<{}>> {
	return await resAttemptAsync(async () => {
		// Require admin permission
		const session = await serveAdminSession();

		const parsed = z.object({
			newPermission: z.nativeEnum(AccountPermission),
			userEmail: z.string().email(),
		}).safeParse({
			newPermission: formData.get("new-permission"),
			userEmail: formData.get("user-email"),
		});
		if (!parsed.success) throw new UserFacingError("That permission or account is not valid.");
		const { newPermission, userEmail } = parsed.data;

		let res = await db`update account set permission=${newPermission} where email=${userEmail} returning email`;

		if (res.count == 0) throw new UserFacingError("Account does not exist!");

		return resOk();
	});
}

export async function editName(
	prevState: string,
	formData: FormData
): Promise<string> {
	try {
		const jwtPayload = await serveRequiredSession();
		let fname = formData.get("firstname") as string;
		let lname = formData.get("lastname") as string;

		let res =
			await db`update account set firstname=${fname}, lastname=${lname} where email=${jwtPayload.email} returning isemailverified`;
		if (res.count === 0) {
			return "Email does not exist!";
		}

		await login(
			jwtPayload.email,
			jwtPayload.permission as AccountPermission,
			fname,
			lname,
			res.at(0)!.isemailverified as boolean,
			jwtPayload.isBanned
		);

		return "";
	} catch (error) {
		if (error instanceof Error && error.message.includes("Unauthorized")) {
			redirect("/user/login");
		}
		console.error("[EDIT NAME]", error);
		return "An error occurred updating your name";
	}
}

export async function resendVerificationLink(
	prevState: ActionResponse,
	formData: FormData
): Promise<ActionResponsePayload<{ sentAt: Date; validUntil: Date }>> {
	let JWTPayload;
	try {
		JWTPayload = await serveRequiredSession();
	} catch (error) {
		return ActionResponse.Error("Authentication required");
	}

	if (JWTPayload.isemailverified) {
		return ActionResponse.Error("Email has already been verified!");
	}

	try {
		const code = await AccountServe.issueVerificationCode(JWTPayload.email, VERIFICATION_EMAIL_COOLDOWN_MINUTES);
		if (code == null) {
			return ActionResponse.Error(`A link was sent a moment ago. Please wait ${VERIFICATION_EMAIL_COOLDOWN_MINUTES} minutes before asking for another.`);
		}

		if (!(await sendVerificationEmail(JWTPayload.email, code, JWTPayload.firstname, JWTPayload.lastname))) {
			return ActionResponse.Error("An error occurred processing email!");
		}
	} catch (error) {
		console.error("An error occurred processing email!", error);
		return ActionResponse.Error("An error occurred processing email!");
	}

	return ActionResponse.Ok({
		sentAt: new Date(),
		validUntil: new Date(Date.now() + envConfig.emailVerificationExpirationMinutes * 60000)
	});
}

export async function sendPasswordResetEmail(
	prevState: ActionResponse,
	formData: FormData
): Promise<APIData<{ validUntil: Date }>> {
	const parsedEmail = z.string().email().safeParse(formData.get("email"));
	if (!parsedEmail.success) return resError(parsedEmail.error.toString());

	// Every request can send a mail, so each address gets only a few an hour. This depends on the
	// address of the caller, never on the email, so it says nothing about which emails have accounts.
	if (!takeResetQuota(getClientIp(headers()))) return resError(TOO_MANY_REQUESTS_FROM_IP);

	// The answer is the same whether or not the account exists and whether or not a mail went
	// out, so this form cannot be used to find out which emails have accounts. The details go
	// to the server log only.
	try {
		await AccountServe.sendPasswordReset(parsedEmail.data.trim().toLowerCase());
	} catch (error) {
		console.error("[PASSWORD RESET]", error);
	}

	return resOkData({ validUntil: new Date(Date.now() + envConfig.accountPasswordResetExpiration * 60000) });
}

const resetPasswordSchema = z.object({
	newPassword: z.string(),
	code: z.string()
});
export async function resetPassword(prevState: ActionResponse, formData: FormData): Promise<APIData<{}>> {
	const parsedForm = resetPasswordSchema.safeParse({
		newPassword: formData.get("new-password"),
		code: formData.get("code")
	});
	if (!parsedForm.success) return resError(parsedForm.error.toString());

	// Query a password reset request with the given code.
	const passwordReset = (await db`SELECT * FROM AccountPasswordResetCode WHERE Code=${parsedForm.data.code}`).at(0);
	if (passwordReset == null || new Date() > addMinutes(passwordReset.createdat as Date, envConfig.accountPasswordResetExpiration)) {
		redirect(`${envConfig.hostURL}/not-found`);
	}

	const passwordResetAccountEmail = passwordReset.accountemail as string;

	const passwordIssues = validatePassword(parsedForm.data.newPassword);
	if (passwordIssues != null) return resError(passwordIssues);

	try {
		await db.begin(async (dbTransaction) => {
			await dbTransaction`UPDATE Account SET Password=${hashAndSaltPassword(parsedForm.data.newPassword)}, SessionVersion = SessionVersion + 1 WHERE Email=${passwordResetAccountEmail}`;
			await dbTransaction`DELETE FROM AccountPasswordResetCode WHERE Code=${parsedForm.data.code}`;
		});

		return resOk();
	}
	catch (error) {
		return resError(`${error}`);
	}
}

export async function editPassword(
	prevState: string,
	formData: FormData
): Promise<string> {
	try {
		const jwtPayload = await serveRequiredSession();
		let currentPassword = formData.get("password") as string;
		let newPassword = formData.get("new_password") as string;
		let confirmNewPassword = formData.get("confirm_new_password") as string;

		if (newPassword !== confirmNewPassword) {
			return "New Password and Confirm New Password fields do not match!";
		}

		let passwordErr = validatePassword(newPassword);
		if (passwordErr) {
			return passwordErr;
		}

		if (!(await checkIfPasswordCorrect(jwtPayload.email, currentPassword))) {
			return "Incorrect Password!";
		}

		let newHash = hashAndSaltPassword(newPassword);

		let res =
			await db`update account set password=${newHash} where email=${jwtPayload.email}`;

		if (res.count === 0) {
			return `Cannot find user with email ${jwtPayload.email}`;
		}

		// End every session that used the old password, then sign this browser in again.
		await endAllSessions(jwtPayload.email);
		setSessionTokenCookie(await login(
			jwtPayload.email,
			jwtPayload.permission as AccountPermission,
			jwtPayload.firstname,
			jwtPayload.lastname,
			jwtPayload.isemailverified,
			jwtPayload.isBanned
		));

		return "";
	} catch (error) {
		if (error instanceof Error && error.message.includes("Unauthorized")) {
			redirect("/user/login");
		}
		console.error("[EDIT PASSWORD]", error);
		return "An error occurred updating your password";
	}
}

const addFundsSchema = z.object({
	amountInDollars: z.coerce.number().finite().gt(0).max(100_000),
	transactionType: z.enum(["cash", "gift"]),
	sendEmail: z.coerce.boolean(),
	accountEmail: z.string().email(),
});

export async function addFunds(
	prevState: any,
	formData: FormData
): Promise<APIData<{ sentEmail: boolean; transaction: WalletTransaction; }>> {
	// Parse and validate form data
	const parsedForm = addFundsSchema.safeParse({
		amountInDollars: formData.get("amount-in-dollars"),
		transactionType: formData.get("transaction-type"),
		accountEmail: formData.get("account-email"),
		sendEmail: formData.get("send-email"),
	});

	if (!parsedForm.success) return resError("Enter an amount between $0.01 and $100,000.");

	// Require admin permission
	try {
		const session = await serveAdminSession();
	} catch (error) {
		return resError("You do not have permission.");
	}

	// Verify account exists
	const fundingAccount = await AccountServe.queryByEmail(parsedForm.data.accountEmail);

	if (!fundingAccount) return resError("That account does not exist!");

	const amountInCents = dollarsToCents(parsedForm.data.amountInDollars);

	try {
		// Create transaction
		const transaction: Omit<WalletTransaction, "id"> = {
			accountEmail: parsedForm.data.accountEmail,
			amountInCents,
			feesInCents: 0,
			customerPaidInCents: parsedForm.data.transactionType === "gift" ? 0 : amountInCents,
			paymentMethod: parsedForm.data.transactionType as WalletTransactionPaymentMethod,
			paymentStatus: WalletTransactionStatus.Paid,
			paidAt: new Date(),
		};

		const transactionId = await AccountServe.insertTransaction(transaction);
		const completeTransaction: WalletTransaction = {
			...transaction,
			id: transactionId,
		};

		// Generate PDF receipt
		let transactionPDFStream = null;
		try {

			transactionPDFStream = await makeTransactionPDF(
				completeTransaction,
				fundingAccount
			);

		} catch (ex) {

			console.error("Failed to generate transaction PDF for email receipt:", ex);

		}

		// Send email if requested and conditions are met which for now, will always be the case.
		const shouldSendEmail =
			parsedForm.data.sendEmail &&
			completeTransaction.paymentStatus === WalletTransactionStatus.Paid &&
			completeTransaction.customerPaidInCents > 0;

		if (shouldSendEmail) {
			try {
				await sendEmail(
					parsedForm.data.accountEmail,
					"Thank you for your Deposit",
					await fundsAdded(completeTransaction),
					transactionPDFStream
						? [{ filename: "receipt.pdf", content: transactionPDFStream }]
						: undefined
				);

				return resOkData({
					sentEmail: true,
					transaction: completeTransaction,
				});

			} catch (ex) {

				console.error("Failed to send email:", ex);
				return resOkData({
					sentEmail: false,
					transaction: completeTransaction,
				});

			}
		}

		return resOkData({
			sentEmail: false,
			transaction: completeTransaction,
		});

	} catch (ex) {
		console.error("Failed to add funds:", ex);
		return resError("Failed to add funds!");
	}
}