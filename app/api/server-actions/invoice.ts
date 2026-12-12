"use server";

import { RequestServe } from "@/app/Types/Request/RequestServe";
import db from "@/app/api/Database";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serveMaintainerSession, serveRequiredSession } from "../util/SessionHelper";
import ActionResponse, { ActionResponsePayload } from "./ActionResponse";

const payInvoiceSchema = z.object({ requestId: z.coerce.number().int() });
export async function payInvoice(
	prevState: ActionResponsePayload<undefined>,
	data: FormData
): Promise<ActionResponsePayload<undefined>> {
	// Check the caller before anything is read, so an anonymous call learns nothing about orders.
	let JWTPayload;
	try {
		JWTPayload = await serveRequiredSession();
	} catch (error) {
		return ActionResponse.Error("Authentication required");
	}

	const parsedData = payInvoiceSchema.safeParse({
		requestId: data.get("requestId")
	});

	if (!parsedData.success) {
		console.error("[invoice] invalid input", parsedData.error);
		return ActionResponse.Error<undefined>("Some of the values are not valid.");
	}

	const request = await RequestServe.fetchByIDWithAll(
		parsedData.data.requestId
	);
	if (request == undefined) {
		return ActionResponse.Error("Request does not exist!");
	}

	if (request.requesterEmail != JWTPayload.email) {
		return ActionResponse.ErrorLackPermission();
	}

	if (request.quote == undefined) {
		return ActionResponse.Error(
			"An invoice has not been assigned to this request!"
		);
	}

	// A quote below zero must never be payable: paying it would raise the balance.
	if (request.quote.totalPriceInCents < 0) {
		return ActionResponse.Error("This quote is not valid. Please contact the lab.");
	}


	console.log(
		`Paying for request #${request.id} for \$${
			request.quote!.totalPriceInCents
		}!`
	);

	try {
		// The balance check and the payment happen in one transaction. The account row is locked
		// first, so two payments by the same account run one after the other and the second one
		// sees what the first one spent. Checked separately, both used to pass.
		const outcome = await db.begin(async (dbTransaction) => {
			await dbTransaction`SELECT email FROM account WHERE email=${JWTPayload.email} FOR UPDATE`;

			const deposited = Number((await dbTransaction`SELECT COALESCE(SUM(AmountInCents), 0) AS sum FROM WalletTransaction WHERE AccountEmail=${JWTPayload.email} AND Status='paid'`)[0].sum);
			const spent = Number((await dbTransaction`SELECT COALESCE(SUM(TotalPriceInCents), 0) AS sum FROM Request WHERE OwnerEmail=${JWTPayload.email} AND PaidAt IS NOT NULL`)[0].sum);
			const current = (await dbTransaction`SELECT TotalPriceInCents, PaidAt FROM Request WHERE Id=${request.id} FOR UPDATE`)[0];

			if (current.paidat != null) return "already paid";
			const priceInCents = Number(current.totalpriceincents);
			if (current.totalpriceincents == null || !Number.isFinite(priceInCents) || priceInCents < 0) return "not valid";
			if (deposited - spent < priceInCents) return "balance too low";

			const updated = await dbTransaction`UPDATE Request SET PaidAt = NOW() WHERE Id=${request.id} AND PaidAt IS NULL`;
			if (updated.count !== 1) return "already paid";
			return "paid";
		});

		if (outcome === "balance too low") return ActionResponse.Error("You do not have the required balance!");
		if (outcome === "already paid") return ActionResponse.Error("This request has already been paid.");
		if (outcome === "not valid") return ActionResponse.Error("This quote is not valid. Please contact the lab.");

		revalidatePath("/");

		return ActionResponse.Ok(undefined);
	} catch (error) {
		console.log(error);
		return ActionResponse.Error("Something went wrong!");
	}
}

const forceAcceptInvoiceSchema = z.object({ requestId: z.coerce.number().int() });
export async function forceAcceptInvoice(
	data: FormData
): Promise<ActionResponsePayload<undefined>> {
	let jwtPayload;
	try {
		jwtPayload = await serveMaintainerSession();
	} catch {
		return ActionResponse.ErrorLackPermission();
	}

	const parsedData = forceAcceptInvoiceSchema.safeParse({
		requestId: data.get("requestId")
	});

	if (!parsedData.success) {
		console.error("[invoice] invalid input", parsedData.error);
		return ActionResponse.Error<undefined>("Some of the values are not valid.");
	}

	const request = await RequestServe.fetchByIDWithAll(parsedData.data.requestId);
	if (request == undefined) {
		return ActionResponse.Error("Request does not exist!");
	}

	if (request.quote == undefined) {
		return ActionResponse.Error(
			"An invoice has not been assigned to this request!"
		);
	}

	if (request.quote.isPaid) {
		return ActionResponse.Error("This request has already been paid.");
	}

	console.log(
		`Maintainer ${jwtPayload.email} force-accepting request #${request.id} for $${
			request.quote.totalPriceInCents / 100
		}.`
	);

	try {
		await db.begin(async (dbTransaction) => {
			await RequestServe.setAsPaid(request.id, dbTransaction);
		});

		revalidatePath("/");

		return ActionResponse.Ok(undefined);
	} catch (error) {
		console.log(error);
		return ActionResponse.Error("Something went wrong!");
	}
}
