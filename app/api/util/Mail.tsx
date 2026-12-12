import getConfig from "@/app/getConfig";
import { WalletTransaction } from "@/app/Types/Account/Wallet";
import { RequestEmail, RequestWithParts } from "@/app/Types/Request/Request";
import { RequestServe } from "@/app/Types/Request/RequestServe";
import { randomUUID } from "crypto";
import type { Readable } from "stream";
import DOMPurify from "isomorphic-dompurify";
import nodemailer from "nodemailer";
import SMTPTransport from "nodemailer/lib/smtp-transport";
import "server-only";
import { formateDate, formateDateWithTime } from "./Constants";

DOMPurify.setConfig({ USE_PROFILES: { html: false } });

const envConfig = getConfig();

const transportOptions: SMTPTransport.Options = {
	host: envConfig.email.host,
	port: 587,
	// Refuse to send the password and the mail when the server offers no encryption.
	// Set EMAIL_REQUIRE_TLS=false only for a local test mail server that has no TLS.
	requireTLS: process.env.EMAIL_REQUIRE_TLS !== "false",
	auth: {
		user: envConfig.email.user,
		pass: envConfig.email.password
	}
};
const transporter = nodemailer.createTransport(transportOptions);

export async function sendRequestEmail(emailKind: RequestEmail["kind"], request: RequestWithParts) {
	try {
		let emailSubject: string;
		let emailHTML: string;

		let trackingId = randomUUID();

		if (emailKind === "approved") {
			emailSubject = `Request for ${request.name} Approved`;
			emailHTML = await requestQuotedFreeHTML(request, trackingId);
		}
		else if (emailKind === "completed") {
			emailSubject = `Request for ${request.name} Completed`;
			emailHTML = await requestCompletedHTML(request, trackingId);
		}
		else if (emailKind === "quoted") {
			emailSubject = `Request for ${request.name} Quoted`;
			emailHTML = await requestQuotedHTML(request, trackingId);
		}
		// else if (email.kind == "received") {
		else {
			emailSubject = `Request for ${request.name} Received`;
			emailHTML = await requestReceivedHTML(request, trackingId);
		}

		await sendEmail(request.requesterEmail, emailSubject, emailHTML);

		await RequestServe.createSuccessfulEmail(trackingId, emailKind, request.id);
	}
	catch (error) {
		let failedReason: string = error instanceof Error ? error.name : "Unknown";

		await RequestServe.createFailedEmail(emailKind, request.id, failedReason);
	}
}

/**
 * An attachment is a name and the bytes themselves. A path or a URL is not accepted, because
 * the mailer would read that file or fetch that address on the server.
 */
export type EmailAttachment = { filename: string; content: Buffer | Readable };

export async function sendEmail(to: string, subject: string, html: string, attachments?: EmailAttachment[]) {
	try {
		const sessionInfo = await transporter.sendMail({
			from: `Additive Manufacturing Lab of PNW <${envConfig.email.user}>`,
			to,
			subject,
			html,
			// Copy only the two fields, so no other mailer option (path, href, raw) can get through.
			attachments: attachments?.map((a) => ({ filename: a.filename, content: a.content }))
		});
		return sessionInfo.messageId;
	} catch (error) {
		console.error(
			`Failed to send email to ${to} through ${transporter.options}`
		);
		throw error;
	}
}

/**
 * Send verification email to user after account creation or when they request resend
 * Does not throw - logs error and returns false on failure
 * This prevents account creation from failing if email delivery fails
 */
export async function sendVerificationEmail(
	email: string,
	verificationCode: string,
	firstName?: string,
	lastName?: string
): Promise<boolean> {
	try {
		const verifyUrl = `${envConfig.hostURL}/user/verify-email/?token=${verificationCode}`;
		const html = await verifyEmailTemplate(verifyUrl);
		
		await sendEmail(
			email,
			"Confirm your Email - PNW Additive Manufacturing Lab",
			html
		);
		
		console.log(`[MAIL] Verification email sent to ${email}`);
		return true;
	} catch (error) {
		console.error(
			`[MAIL ERROR] Failed to send verification email to ${email}:`,
			error instanceof Error ? error.message : error
		);
		// Don't throw - allow account creation to proceed even if email fails
		return false;
	}
}

/**
 * Sent to an address that already has a verified account when someone tries to sign up with it.
 * It says nothing about who tried, because that text comes from a stranger.
 * Does not throw - logs error and returns false on failure
 */
export async function sendAccountExistsEmail(email: string): Promise<boolean> {
	try {
		await sendEmail(
			email,
			"Sign in to your account - PNW Additive Manufacturing Lab",
			await accountExistsTemplate(`${envConfig.hostURL}/user/login`, `${envConfig.hostURL}/user/forgot-password`)
		);
		return true;
	} catch (error) {
		console.error(
			`[MAIL ERROR] Failed to send account notice to ${email}:`,
			error instanceof Error ? error.message : error
		);
		return false;
	}
}

export async function emailTemplate(content: string) {
	return `
		<div style="font-family:inherit;background-color:rgb(248,248,248);padding:1.5rem;border-radius:12px;color:rgb(64,64,64);">
			<h2 style="margin-top:0px; font-family:'Helvetica'; letter-spacing:0.025em; font-weight:bolder;"><span style="color: #b1810b;">PNW</span> Additive Manufacturing Lab</h2>
			
			<div style="max-width: 850px;">
				${content}
			</div>
		</div>`;
}

export async function emailTemplateDearUser(
	firstName: string,
	lastName: string,
	content: string
) {
	return emailTemplate(`
		${`<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			Dear ${DOMPurify.sanitize(firstName)} ${DOMPurify.sanitize(lastName)},
		</p>`}
		${content}`);
}

export async function fundsAdded(transaction: WalletTransaction) {
	return emailTemplate(`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			\$${(transaction.amountInCents / 100).toFixed(2)} has been added to your account. You can apply these funds to pay for our Additive Manufacturing Lab. 
		</p>
		<a href=${`${envConfig.hostURL}/user/profile#wallet-transaction-${transaction.id}`} target="_blank" style="font-family: inherit; text-decoration:none; height: fit-content; width: fit-content; display: block;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">View Wallet</button>
		</a>`
	);
}

export async function verifyEmailTemplate(verifyUrl: string) {
	return emailTemplate(`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			To complete your registration, please verify your email address by clicking the button below.
		</p>
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			If you did not try to create an account, ignore this email.
		</p>
		<a href=${verifyUrl} target="_blank" style="font-family: inherit; text-decoration:none;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">Verify Email</button>
		</a>
	`);
}

export async function passwordResetTemplate(passwordResetUrl: string) {
	return emailTemplate(`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			It seems you've forgotten your password. Just click the button below, and you'll be taken to a secure page where you can create a new password.
		</p>
		<a href=${passwordResetUrl} target="_blank" style="font-family: inherit; text-decoration:none;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">Reset Password</button>
		</a>
	`);
}

export async function accountExistsTemplate(signInUrl: string, resetPasswordUrl: string) {
	return emailTemplate(`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			Someone tried to create an account with this email. If it was you, sign in or reset your password.
		</p>
		<a href="${DOMPurify.sanitize(signInUrl)}" target="_blank" style="font-family: inherit; text-decoration:none; height: fit-content; width: fit-content; display: block;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">Sign In</button>
		</a>
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			Forgot your password? <a href="${DOMPurify.sanitize(resetPasswordUrl)}" target="_blank">Reset it here</a>. If it was not you, you can ignore this email.
		</p>
	`);
}

export async function requestReceivedHTML(request: RequestWithParts, trackingId?: string) {
	return emailTemplateDearUser(
		request.firstName,
		request.lastName,
		`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			Your request for ${DOMPurify.sanitize(request.name)} has been received. We are currently processing your request,
			and a quote will be provided within 1-2 business days. Please note that printing will not begin until your quote has been paid.
		</p>
		<a href=${`${envConfig.hostURL}/dashboard/user/${request.id}${trackingId ? `?trackingId=${trackingId}` : ""}`} target="_blank" style="font-family: inherit; text-decoration:none; height: fit-content; width: fit-content; display: block;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">View Request</button>
		</a>`
	);
}

export async function requestQuotedHTML(request: RequestWithParts, trackingId?: string) {
	return emailTemplateDearUser(
		request.firstName,
		request.lastName,
		`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			Your request for ${DOMPurify.sanitize(request.name)} has been approved and quoted and is estimated to be completed by ${formateDate(request.quote!.estimatedCompletionDate)}. To continue, please review and approve the quote on our website.
		</p>
		<a href=${`${envConfig.hostURL}/dashboard/user/${request.id}${trackingId ? `?trackingId=${trackingId}` : ""}#payment_details`} target="_blank" style="font-family: inherit; text-decoration:none; height: fit-content; width: fit-content; display: block;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">View Quote</button>
		</a>`
	);
}

export async function requestQuotedFreeHTML(request: RequestWithParts, trackingId?: string) {
	return emailTemplateDearUser(
		request.firstName,
		request.lastName,
		`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			Your request for ${DOMPurify.sanitize(request.name)} has been approved and is estimated to be completed by ${formateDate(request.quote!.estimatedCompletionDate)}. 
		</p>
		<a href=${`${envConfig.hostURL}/dashboard/user/${request.id}${trackingId ? `?trackingId=${trackingId}` : ""}#payment_details`} target="_blank" style="font-family: inherit; text-decoration:none; height: fit-content; width: fit-content; display: block;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">View Request</button>
		</a>`
	);
}

export async function requestCompletedHTML(request: RequestWithParts, trackingId?: string) {
	return emailTemplateDearUser(request.firstName, request.lastName,
		`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			Your request for ${DOMPurify.sanitize(request.name)} has been completed. You may pick up your parts during our scheduled <a href=${`${envConfig.hostURL}/schedule`}>pickup hours</a> whenever you are available. Thank you for choosing the Additive Manufacturing Lab of PNW!
		</p>
		<a href=${`${envConfig.hostURL}/dashboard/user/${request.id}${trackingId ? `?trackingId=${trackingId}` : ""}`} target="_blank" style="font-family: inherit; text-decoration:none; height: fit-content; width: fit-content; display: block;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">View Request</button>
		</a>`
	);
}

export async function maintainerRequestReceived(request: RequestWithParts) {
	return emailTemplate(`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			${DOMPurify.sanitize(request.firstName)} ${DOMPurify.sanitize(request.lastName)} has submitted a new request for ${DOMPurify.sanitize(request.name)}${request.needBy ? ` expected by ${formateDateWithTime(request.needBy)}` : ""}.
		</p>
		<a href=${`${envConfig.hostURL}/dashboard/maintainer/orders/${request.id}`} target="_blank" style="font-family: inherit; text-decoration:none; height: fit-content; width: fit-content; display: block;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">Manage Request</button>
		</a>`);
}

export async function formatPartFlagged(requestId: number, message: string) {
	return emailTemplate(`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			A PNW3D staff member has identified an issue with your model.
		</p>
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			Message from PNW3D Staff: ${DOMPurify.sanitize(message)}
		</p>
		<a href=${`${envConfig.hostURL}/dashboard/user/${requestId}`} target="_blank" style="font-family: inherit; text-decoration:none; height: fit-content; width: fit-content; display: block;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">View Issues</button>
		</a>`);
}

export async function formatPartUnFlagged(requestId: number) {
	return emailTemplate(`
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			A PNW3D staff has removed an issue from your model.
		</p>
		<p style="font-family: inherit; color: rgb(64, 64, 64); font-size: medium;">
			A PNW3D staff member has reviewed your model and removed the issue flag. You can expect progress updates as your request continues through the process.
		</p>
		<a href=${`${envConfig.hostURL}/dashboard/user/${requestId}`} target="_blank" style="font-family: inherit; text-decoration:none; height: fit-content; width: fit-content; display: block;">
			<button style="font-family: inherit; text-decoration: none; border-radius: 5px; padding: 1rem 1.2rem 1rem 1.2rem; padding-top: 12px; padding-bottom: 12px; display: block; margin-bottom: 0px; outline: none; border: none; background-color: #2b2b2b; color: white; font-size: large; font-weight: 500; text-wrap: nowrap; width: auto; font-size: small;">View Request</button>
		</a>`);
}