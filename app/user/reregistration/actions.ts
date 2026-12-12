"use server";

import { resAttemptAsync, resError, resOk, resUnauthorized } from "@/app/api/APIResponse";
import { serveRequiredSession } from "@/app/api/util/SessionHelper";
import { RegistrationSpanIDSchema } from "@/app/Types/RegistrationSpan/RegistrationSpan";
import { recordAccountInRegistrationSpan } from "@/app/Types/RegistrationSpan/RegistrationSpanServe";
import { z } from "zod";

const registerAccountToReregistrationSpanSchema = z.object({
	spanId: RegistrationSpanIDSchema,
	yearOfStudy: z.string().min(1),
	department: z.string().min(1),
});

export async function actionRegisterAccountToReregistrationSpan(formData: FormData) {
	return await resAttemptAsync(async () => {
		let JWT;
		try {
			JWT = await serveRequiredSession();
		} catch (error) {
			return resUnauthorized();
		}

		const parse = registerAccountToReregistrationSpanSchema.safeParse({
			spanId: formData.get("registration-span-id"),
			yearOfStudy: formData.get("year-of-study"),
			department: formData.get("department"),
		});

		if (!parse.success) return resError("Some of the values are not valid.");

		await recordAccountInRegistrationSpan(
			parse.data.spanId,
			JWT.email,
			parse.data.yearOfStudy,
			parse.data.department
		);

		return resOk();
	});
}