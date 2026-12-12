import { resError, resOk } from "@/app/api/APIResponse";
import { VERIFICATION_EMAIL_COOLDOWN_MINUTES } from "@/app/api/util/AccountHelper";
import { sendVerificationEmail } from "@/app/api/util/Mail";
import { serveRequiredSession } from "@/app/api/util/SessionHelper";
import AccountServe from "@/app/Types/Account/AccountServe";
import { NextRequest, NextResponse } from "next/server";

/**
 * POST /api/auth/verification/resend
 * 
 * Resend verification email to authenticated user
 * 
 * Request body:
 * - (empty, uses session email)
 * 
 * Response:
 * - 200: Verification email sent (or resent)
 * - 401: Not authenticated
 * - 400: User already verified or account not found
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
	try {
		// Require authenticated session
		const session = await serveRequiredSession();

		// Check if user already verified
		const account = await AccountServe.queryByEmail(session.email);
		if (!account) {
			return NextResponse.json(
				resError("Account not found"),
				{ status: 400 }
			);
		}

		if (account.isEmailVerified) {
			return NextResponse.json(
				resError("Email is already verified"),
				{ status: 400 }
			);
		}

		// New code, replacing the old one. Refused while the last link is younger than the cooldown.
		const verificationCode = await AccountServe.issueVerificationCode(
			session.email,
			VERIFICATION_EMAIL_COOLDOWN_MINUTES
		);
		if (verificationCode == null) {
			return NextResponse.json(
				resError("A link was sent a moment ago. Please wait a few minutes before asking for another."),
				{ status: 429 }
			);
		}

		// Send verification email
		const emailSent = await sendVerificationEmail(
			session.email,
			verificationCode,
			session.firstname,
			session.lastname
		);

		if (!emailSent) {
			return NextResponse.json(
				resError("Failed to send verification email. Please try again later."),
				{ status: 500 }
			);
		}

		return NextResponse.json(resOk());

	} catch (error) {
		if (error instanceof Error) {
			if (error.message.includes("Unauthorized")) {
				return NextResponse.json(
					resError("Authentication required"),
					{ status: 401 }
				);
			}

			console.error("[VERIFICATION RESEND]", error.message);
			return NextResponse.json(
				resError(error.message),
				{ status: 400 }
			);
		}

		console.error("[VERIFICATION RESEND] Unknown error:", error);
		return NextResponse.json(
			resError("Failed to resend verification email"),
			{ status: 500 }
		);
	}
}
