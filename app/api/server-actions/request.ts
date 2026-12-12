"use server";

import { AccountPermission } from "@/app/Types/Account/Account";
import { isAllComplete, isAllPending } from "@/app/Types/Part/Part";
import { isPaid } from "@/app/Types/Request/Request";
import { deleteModelFiles, findModelsOnlyUsedByRequest } from "@/app/api/util/ModelFileCleanup";
import { RequestServe } from "@/app/Types/Request/RequestServe";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { serveMaintainerSession, serveRequiredSession } from "../util/SessionHelper";

const payRequestSchema = z.object({
	requestId: z.coerce.number().int()
});
export async function cancelRequest(prevState: string, data: FormData) {
	// The caller is checked first, so an anonymous call cannot find out which orders exist.
	let jwtPayload;
	try {
		jwtPayload = await serveRequiredSession();
	} catch (error) {
		return "Authentication required";
	}

	const parsedData = payRequestSchema.safeParse({
		requestId: data.get("requestId")
	});
	if (!parsedData.success) {
		console.error("[request] invalid input", parsedData.error);
		return "Some of the values are not valid.";
	}

	const request = await RequestServe.fetchByIDWithAll(
		parsedData.data.requestId
	);
	if (request == null) return "Request does not exist";

	if (
		jwtPayload.email != request.requesterEmail &&
		jwtPayload.permission == AccountPermission.User
	) {
		return "You do not have access to this resource!";
	}

	// TODO: Make sure nothing has started printing AND the quote has not been paid!
	if (!isAllPending(request.parts) || isPaid(request)) {
		return "You cannot cancel at this time!";
	}

	// Find the models only this order uses before the parts (the link to them) are deleted with it.
	const models = await findModelsOnlyUsedByRequest(request.id);
	await RequestServe.delete(request.id);
	await deleteModelFiles(models);
	redirect("/dashboard/user");
}

const fulfillRequestSchema = z.object({
	requestId: z.coerce.number().int()
});
export async function fulfillRequest(
	prevState: string,
	data: FormData
): Promise<string> {
	try {
		await serveMaintainerSession();
	} catch {
		return "You do not have access to this resource!";
	}

	const parsedData = fulfillRequestSchema.safeParse({
		requestId: data.get("requestId")
	});
	if (!parsedData.success) {
		console.error("[request] invalid input", parsedData.error);
		return "Some of the values are not valid.";
	}

	const request = await RequestServe.fetchByIDWithAll(
		parsedData.data.requestId
	);
	if (request == null) return "Request does not exist";

	// TODO: Make sure nothing has started printing AND the quote has not been paid!
	// Correction: What if we have already printed them out for free or been paid another way outside of the website?
	// - We still want to track the order as it was last configured.
	if (!isAllComplete(request.parts)) 
	{
		// Update database and mark all as completed.
		await RequestServe.setPartsAsPrinted(request.id);
	}

	await RequestServe.setAsFulfilled(request.id);
	revalidatePath("/");
	return "";
}

const deleteRequestSchema = z.object({
	requestId: z.coerce.number().int()
});
export async function deleteRequest(prevState: string, data: FormData): Promise<string> {
	try {
		await serveMaintainerSession();
	} catch {
		return "You do not have access to this resource!";
	}

	const parsedData = deleteRequestSchema.safeParse({requestId: data.get("requestId")});
	if (!parsedData.success) {
		console.error("[request] invalid input", parsedData.error);
		return "Some of the values are not valid.";
	}

	const request = await RequestServe.fetchByIDWithAll(
		parsedData.data.requestId
	);
	if (request == null) return "Request does not exist";

	if (isPaid(request)) return "Request cannot be deleted if Quote has been Paid!";

	// Find the models only this order uses before the parts (the link to them) are deleted with it.
	const models = await findModelsOnlyUsedByRequest(request.id);
	await RequestServe.delete(request.id);
	await deleteModelFiles(models);
	redirect("/dashboard/maintainer/orders/");
}