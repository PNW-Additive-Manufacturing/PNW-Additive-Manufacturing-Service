"use server";

import db from "@/app/api/Database";
import { SwatchConfigurationSchema } from "@/app/components/Swatch";
import { HttpUrlSchema } from "@/app/Types/Item";
import { AccountPermission } from "@/app/Types/Account/Account";
import AccountServe from "@/app/Types/Account/AccountServe";
import FilamentServe from "@/app/Types/Filament/FilamentServe";
import { ManufacturingMethodSchema } from "@/app/Types/ManufacturingMethod/ManufacturingMethod";
import ManufacturingMethodServe from "@/app/Types/ManufacturingMethod/ManufacturingMethodServe";
import { MaterialSchema } from "@/app/Types/Material/Material";
import MaterialServe from "@/app/Types/Material/MaterialServe";
import { isAllComplete, isRefunded, PartStatus } from "@/app/Types/Part/Part";
import PartServe from "@/app/Types/Part/PartServe";
import { ProjectSpotlight } from "@/app/Types/ProjectSpotlight/ProjectSpotlight";
import ProjectSpotlightServe from "@/app/Types/ProjectSpotlight/ProjectSpotlightServe";
import Request, {
    calculateTotalCost,
    isPaid
} from "@/app/Types/Request/Request";
import { RequestServe } from "@/app/Types/Request/RequestServe";
import { dollarsToCents } from "@/app/utils/MathUtils";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { APIData, resError, resOk, resOkData, resUnauthorized } from "../APIResponse";
import {
    formatPartFlagged,
    formatPartUnFlagged,
    sendEmail,
    sendRequestEmail
} from "../util/Mail";
import { serveMaintainerSession } from "../util/SessionHelper";

/**
 * Every export of a "use server" file is a public endpoint: anyone can call it with a
 * POST, whichever page imports it. So each exported function checks the caller itself,
 * as its first statement. Returns the session of a maintainer or admin, or null.
 */
async function staffSession() {
	try {
		return await serveMaintainerSession();
	} catch {
		return null;
	}
}

const NO_ACCESS = "You do not have access to this resource!";
const INVALID_INPUT = "Some of the values are not valid.";

/**
 * Database and file system errors name tables, constraints and server paths, so their text
 * never goes to the browser. The detail is logged here, and the caller gets a fixed message.
 */
function failed(context: string, error: unknown, message: string): string {
	console.error(`[maintainer] ${context}`, error);
	return message;
}

/** True for a foreign key violation: the row is still referenced by another table. */
function isStillInUse(error: unknown): boolean {
	return (error as { code?: string } | null)?.code === "23503";
}

// Money limits. They are bounds of sanity, not pricing policy: no single part or fee of the
// lab comes near them, and they keep NaN, Infinity and negative numbers out of the totals.
const MAX_PART_PRICE_IN_DOLLARS = 10000;
const MAX_FEE_IN_DOLLARS = 10000;
// A lead time beyond a year is a typing error, and very large values break the date math in the order wizard.
const MAX_LEAD_TIME_IN_DAYS = 365;
// A colour is a hex value or a plain colour name. Anything else could carry extra CSS into every page that shows the swatch.
const COLOR_PATTERN = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,20})$/;

/** Shared checks for the numbers and colours of a filament. Returns an error text, or null when all is well. */
function filamentInputError(costInDollars: number, leadTimeInDays: number, colors: (string | undefined)[]): string | null {
	if (costInDollars < 0 || costInDollars > MAX_PART_PRICE_IN_DOLLARS) return "The cost is out of range.";
	if (leadTimeInDays < 0 || leadTimeInDays > MAX_LEAD_TIME_IN_DAYS) return "The lead time must be from 0 to 365 days.";
	if (colors.some((color) => color !== undefined && !COLOR_PATTERN.test(color))) return "A colour must be a hex value such as #1a2b3c.";
	return null;
}

const setPartPriceSchema = z.object({
	requestId: z.coerce.number().int(),
	priceInDollars: z.coerce.number().finite().min(0).max(MAX_PART_PRICE_IN_DOLLARS)
});
export async function setPartPrice(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const parsedData = setPartPriceSchema.safeParse({
		requestId: data.get("requestId"),
		priceInDollars: data.get("priceInDollars")
	});
	if (!parsedData.success) return failed("setPartPrice input", parsedData.error, INVALID_INPUT);

	try {
		await db`UPDATE part SET pricecents=${dollarsToCents(parsedData.data.priceInDollars)} WHERE id=${parsedData.data.requestId}`;
	} catch (err) {
		return failed("setPartPrice", err, "An issue occurred updating the database!");
	}
	revalidatePath("/dashboard/maintainer/orders");
	return "";
}

export async function setQuote(prevState: undefined, data: FormData): Promise<APIData<{}>> {
	if (!(await staffSession())) return resUnauthorized();

	const requestId = data.has("requestId")
		? Number.parseInt(data.get("requestId") as string)
		: null;
	if (requestId == null) return resError("Request ID not provided!");
	let request = await RequestServe.fetchByIDWithAll(requestId!);
	if (request == null) return resError("Request does not exist");

	const estimatedCompletionDate = data.get("estimated-completion-date")?.valueOf() as Date | undefined;
	if (estimatedCompletionDate == undefined) {
		return resError("Completion estimate required!");
	}

	const requester = await AccountServe.queryByEmail(request.requesterEmail);
	if (requester == undefined) return resError("Account no-longer exists!");

	const parts = await PartServe.fetchOfRequest(request);

	if (parts.length == 0) return resError("Request has zero parts");


	// The fee comes from the browser. A negative fee used to push the total to zero (which
	// marks the order paid) or below zero (which turned "pay" into a wallet credit).
	const parsedFees = z.coerce.number().finite().min(0).max(MAX_FEE_IN_DOLLARS).safeParse(data.get("cost_fees") ?? 0);
	if (!parsedFees.success) return resError("Fees must be a number from 0 up.");

	const costs = calculateTotalCost(request, parsedFees.data);
	if (!Number.isFinite(costs.totalCost) || costs.totalCost < 0) return resError("The total of a quote cannot be below zero.");
	const priceInCents = dollarsToCents(costs.totalCost);

	// A zero total marks the order paid without any payment, so staff must ask for it on purpose.
	// A bad price or fee that happens to add up to zero is refused instead of giving free printing.
	const isFreeOfCharge = data.get("free-of-charge") != null && data.get("free-of-charge") !== "false";
	if (priceInCents == 0 && !isFreeOfCharge)
		return resError("This quote totals $0.00. Confirm that the order is free of charge to submit it.");

	console.log(costs);

	// if (priceInDollars > 100) return "Quote is exceeding maximum value of $100";

	try {
		await RequestServe.setQuote(requestId, costs, estimatedCompletionDate);
		console.log("Updated quote! for ", requestId, priceInCents);
	} catch (error) {
		console.error(error);
		return resError("An exception occurred updating database.");
	}

	// A free order (confirmed by staff above) needs no payment, so it is marked as paid.
	if (priceInCents == 0) await RequestServe.setAsPaid(request.id);

	// Lazy method of updating fields of quote property on Request.
	request = (await RequestServe.fetchByIDWithAll(requestId))!;

	try {
		if (priceInCents == 0) {
			sendRequestEmail("approved", request);
			// await sendEmail(request.requesterEmail, `Request approved for ${request.name}`, await requestQuotedFreeHTML(request));
		}
		else {
			sendRequestEmail("quoted", request);
			// await sendEmail(request.requesterEmail, `Request quoted for ${request.name}`, await requestQuotedHTML(request));
		}
	} catch (error) {
		console.error("Failed to send Email!", error);
	}

	revalidatePath("/dashboard/maintainer/orders/");
	return resOk();
}

export async function getOrders(): Promise<Request[]> {
	if (!(await staffSession())) return [];

	return await RequestServe.fetchAll();
}

export async function setPartPrinter(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const parsedPartId = z.coerce.number().int().safeParse(data.get("part_id"));
	const printerName = data.get("printer_name");
	if (!parsedPartId.success || typeof printerName !== "string" || printerName.length > 100) return "Invalid part or printer.";

	let result;
	try {
		result = await db`update part set AssignedPrinterName=${printerName == "unassigned" ? null : printerName
			} where id=${parsedPartId.data} returning id`;
	} catch (e) {
		return failed("setPartPrinter", e, "The printer could not be assigned.");
	}

	if (result.count == 0) return "No part found";

	return "";
}

const revokePartSchema = z.object({
	partId: z.coerce.number().int(),
	reasonForRevoke: z.string().max(2000).nullable()
});
export async function revokePart(data: FormData): Promise<APIData<{ emailSent: boolean }>> {
	if (!(await staffSession())) return resUnauthorized();

	const parsedData = revokePartSchema.safeParse({
		partId: data.get("partId"),
		reasonForRevoke: data.get("reasonForRevoke")
	});
	if (!parsedData.success) return resError(failed("revokePart input", parsedData.error, INVALID_INPUT));

	const queriedPart = await PartServe.queryById(parsedData.data.partId);

	if (queriedPart == null) return resError("Requested part does not exist!");

	// biome-ignore lint/style/noNonNullAssertion: <explanation>
	const partOwnerEmail = (await RequestServe.queryOwnerEmail(queriedPart.requestId))!;
	console.log(partOwnerEmail);

	if (queriedPart.deniedReason !== null && parsedData.data.reasonForRevoke !== null) return resError("Request part has already been denied!");

	try {
		// biome-ignore lint/style/noNonNullAssertion: <explanation>
		await db`UPDATE Part SET Status=${parsedData.data.reasonForRevoke == null ? PartStatus.Pending : PartStatus.Denied}, RevokedReason=${parsedData.data.reasonForRevoke}, PriceCents=NULL WHERE Id=${parsedData.data!.partId}`;
	}
	catch (error) {
		console.log(error);
		return resError("Please try again later!");
	}

	const isUnflagged = parsedData.data.reasonForRevoke == null;
	const subject = isUnflagged ? "Model Issues Resolved" : "Model Issues Flagged";
	const body = isUnflagged
		? await formatPartUnFlagged(queriedPart.requestId)
		// biome-ignore lint/style/noNonNullAssertion: <explanation>
		: await formatPartFlagged(queriedPart.requestId, parsedData.data.reasonForRevoke!);

	let emailSent = false;

	try {
		await sendEmail(partOwnerEmail, subject, body);
		emailSent = true;
	} catch (ex) {
		console.error(ex);
	}

	revalidatePath("/dashboard/maintainer/orders/[orderId]", "page");
	revalidatePath("/dashboard/user/[id]", "page");
	return resOkData({ emailSent });
}

const modifyPartSchema = z.object({
	partId: z.coerce.number().int(),
	status: z.nativeEnum(PartStatus).optional().nullable(),
	costInDollars: z.coerce.number().finite().min(0).max(MAX_PART_PRICE_IN_DOLLARS).optional().nullable(),
	reasonForRefund: z.string().optional().nullable(),
	refundQuantity: z.coerce.number().int().min(1).optional().nullable(),
	supplementedMaterial: z.string().optional().nullable(),
	supplementedColor: z.string().optional().nullable(),
	supplementReason: z.string().optional().nullable()
});
export async function modifyPart(data: FormData): Promise<APIData<{}>> {
	if (!(await staffSession())) return resUnauthorized();

	console.log(data);
	const parsedData = modifyPartSchema.safeParse({
		partId: data.get("partId"),
		status: data.get("status"),
		costInDollars: data.get("costInDollars"),
		reasonForRefund: data.get("reasonForRefund"),
		refundQuantity: data.get("refundQuantity"),
		supplementedMaterial: data.get("material"),
		supplementedColor: data.get("color"),
		supplementReason: data.get("supplement-reason")
	});

	if (!parsedData.success) return resError(failed("modifyPart input", parsedData.error, INVALID_INPUT));

	const previousPart = await PartServe.queryById(parsedData.data.partId);
	if (previousPart == undefined) return resError("Part does not exist!");

	const partRequest = await RequestServe.fetchByIDWithAll(
		previousPart.requestId
	);
	if (partRequest == undefined) return resError("Request does not exist!");

	// https://zod.dev/?id=discriminated-unions

	const newValues: Record<string, any> = {};

	if (parsedData.data!.supplementedColor != undefined && parsedData.data!.supplementedMaterial != undefined) {
		const filament = await FilamentServe.queryByColorAndMaterial(
			parsedData.data!.supplementedColor!,
			parsedData.data!.supplementedMaterial!
		);
		if (filament == undefined)
			return resError("Supplemented filament does not exist!");

		if (parsedData.data.supplementReason != null) {
			newValues["SupplementedReason".toLowerCase()] = parsedData.data.supplementReason;
		}
		newValues["SupplementedFilamentId".toLowerCase()] = filament?.id;
	}

	const includesStatus =
		parsedData.data!.status != undefined &&
		previousPart.status != parsedData.data!.status;

	if (includesStatus) {
		newValues["status"] = parsedData.data!.status!;
		partRequest.parts.find(p => p.id === parsedData.data.partId)!.status = parsedData.data!.status!;
	}

	const includesCost = parsedData.data!.costInDollars != undefined;
	if (includesCost && parsedData.data.costInDollars) newValues["pricecents"] = dollarsToCents(parsedData.data.costInDollars)

	const includesRefund =
		parsedData.data.reasonForRefund != undefined &&
		parsedData.data.refundQuantity != undefined;

	return db.begin(async (dbContext) => {
		if (includesRefund) {
			if (isRefunded(previousPart)) {
				return resError("Schema Error: Part cannot be modified once refunded!");
			}
			if (!isPaid(partRequest)) {
				return resError("Schema Error: Part cannot be refunded without request being paid!");
			}
			if (parsedData.data.refundQuantity! > previousPart.quantity) {
				return resError("Schema Error: Cannot refund more than the quantity ordered!");
			}

			const refundTotalInDollars =
				(parsedData.data!.costInDollars ??
					previousPart.priceInDollars!) *
				parsedData.data.refundQuantity!;

			console.log(`Refunding ${refundTotalInDollars.toFixed(2)}`);

			newValues.refundreason = parsedData.data!.reasonForRefund!;
			newValues.refundquantity = parsedData.data!.refundQuantity!;
		}

		console.log(
			`Modifying Part with ID ${parsedData.data.partId}`,
			newValues
		);

		const hasValuesToUpdate = Object.keys(newValues).length != 0;
		if (!hasValuesToUpdate) return resOk();

		try {
			await dbContext`UPDATE Part SET ${db(
				newValues,
				Object.keys(newValues)
			)} WHERE Id=${parsedData.data.partId}`;
		} catch (error) {
			console.error("Failed to modify Part!", error as Error);
			return resError("An internal error occurred modifying the part!");
		}

		if (isAllComplete(partRequest.parts)) {
			sendRequestEmail("completed", partRequest);
		}

		revalidatePath("/dashboard/maintainer/orders");

		return resOk();
	});
}

const sendEmailSchema = z.object({
	to: z.string().email(),
	subject: z.string(),
	plaintext: z.string()
});
// export async function sendTestEmail(prevState: string, data: FormData) {
// 	console.log(prevState, data);
// 	const parsedData = sendEmailSchema.safeParse({
// 		to: data.get("to"),
// 		subject: data.get("subject"),
// 		plaintext: data.get("plaintext")
// 	});
// 	if (!parsedData.success) return `Schema Failed: ${parsedData.error!}`;

// 	const formattedHTML = await emailTemplate(
// 		`<p style="font-family: inherit; color: rgb(64, 64, 64);">
// 			${parsedData.data.plaintext}
// 		</p>`
// 	);

// 	try {
// 		await sendEmail(
// 			parsedData.data.to,
// 			parsedData.data.subject,
// 			formattedHTML
// 		);
// 		return "";
// 	} catch (error) {
// 		return `${error}`;
// 	}
// }

// export async function 

export async function setRequestFulfilled(
	requestId: string,
	isfulfilled: boolean
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const parsedRequestId = z.coerce.number().int().safeParse(requestId);
	if (!parsedRequestId.success || typeof isfulfilled !== "boolean") return "Invalid request.";

	try {
		const updated = await db`update request set isfulfilled=${isfulfilled} where id=${parsedRequestId.data} returning id`;
		if (updated.count == 0) return "No request found";
	} catch (e) {
		return failed("setRequestFulfilled", e, "The request could not be updated.");
	}

	revalidatePath("/dashboard/maintainer");
	return "";
}

export async function addFilament(
	prevState: string,
	data: FormData
): Promise<{ error: string | null }> {
	if (!(await staffSession())) return { error: NO_ACCESS };

	const materialShortName = data.get("filament-material") as string;
	const methodShortName = data.get("filament-method") as string;
	const colorName = data.get("filament-colorName") as string;
	const monoColor = (data.get("filament-mono-color") as string) || undefined;
	const diColorA = (data.get("filament-di-colorA") as string) || undefined;
	const diColorB = (data.get("filament-di-colorB") as string) || undefined;
	const costRaw = (data.get("filament-material-cost") as string)?.trim();
	const costInDollars = costRaw ? Number.parseFloat(costRaw) : 0;
	const leadTimeInDays = Number.parseInt(data.get("filament-lead-time-in-days") as string);
	const description = (data.get("filament-details") as string) ?? "";

	if (!materialShortName || !methodShortName || !colorName)
		return { error: "Material, method, and color name are required." };
	if (Number.isNaN(costInDollars) || Number.isNaN(leadTimeInDays))
		return { error: "Invalid cost or lead time." };
	const inputError = filamentInputError(costInDollars, leadTimeInDays, [monoColor, diColorA, diColorB]);
	if (inputError) return { error: inputError };

	const colorParsed = SwatchConfigurationSchema.safeParse({
		name: colorName,
		monoColor,
		diColor: diColorA && diColorB ? { colorA: diColorA, colorB: diColorB } : undefined,
	});
	if (!colorParsed.success)
		return { error: "Invalid color configuration." };

	try {
		await FilamentServe.insert({
			material: { shortName: materialShortName } as any,
			manufacturingMethod: { shortName: methodShortName } as any,
			color: colorParsed.data,
			inStock: true,
			isArchived: false,
			costPerGramInCents: dollarsToCents(costInDollars),
			description,
			leadTimeInDays,
			benefits: [],
			cons: [],
			icon: null,
		});
	} catch (e) {
		return { error: failed("addFilament", e, "The filament could not be saved. Check that it is not a duplicate.") };
	}

	revalidatePath("/dashboard/maintainer/filaments");
	return { error: null };
}

export async function addManufacturingMethod(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const shortName = (data.get("shortName") as string)?.trim();
	const wholeName = (data.get("wholeName") as string)?.trim();
	const description = (data.get("description") as string) ?? "";
	const icon = (data.get("icon") as string) || null;
	const benefits = ((data.get("benefits") as string) ?? "").split(",").map(s => s.trim()).filter(Boolean);
	const cons = ((data.get("cons") as string) ?? "").split(",").map(s => s.trim()).filter(Boolean);
	const learnMoreURL = (data.get("learnMoreURL") as string) || undefined;
	const company = (data.get("company") as string) || undefined;
	const unit = (data.get("unit") as string) || "g";

	if (!shortName || !wholeName) return "Short name and whole name are required.";
	if (learnMoreURL !== undefined && !HttpUrlSchema.safeParse(learnMoreURL).success) return "The learn more link must be an http or https URL.";

	const parsed = ManufacturingMethodSchema.safeParse({ shortName, wholeName, description, icon, benefits, cons, learnMoreURL, company, unit });
	if (!parsed.success) return failed("addManufacturingMethod input", parsed.error, INVALID_INPUT);

	try {
		await ManufacturingMethodServe.insert(parsed.data);
	} catch (e) {
		return failed("addManufacturingMethod", e, "The manufacturing method could not be saved.");
	}

	revalidatePath("/dashboard/maintainer/filaments");
	return "";
}

export async function deleteManufacturingMethod(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const shortName = data.get("shortName") as string;
	if (!shortName) return "Short name is required.";

	try {
		await ManufacturingMethodServe.delete(shortName);
	} catch (e) {
		if (isStillInUse(e)) return "This manufacturing method is still used by filaments and cannot be deleted.";
		return failed("deleteManufacturingMethod", e, "The manufacturing method could not be deleted.");
	}

	revalidatePath("/dashboard/maintainer/filaments");
	return "";
}

export async function addMaterial(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const shortName = (data.get("shortName") as string)?.trim();
	const wholeName = (data.get("wholeName") as string)?.trim();
	const description = (data.get("description") as string) ?? "";
	const icon = (data.get("icon") as string) || null;
	const benefits = ((data.get("benefits") as string) ?? "").split(",").map(s => s.trim()).filter(Boolean);
	const cons = ((data.get("cons") as string) ?? "").split(",").map(s => s.trim()).filter(Boolean);
	const learnMoreURL = (data.get("learnMoreURL") as string) || undefined;

	if (!shortName || !wholeName) return "Short name and whole name are required.";
	if (learnMoreURL !== undefined && !HttpUrlSchema.safeParse(learnMoreURL).success) return "The learn more link must be an http or https URL.";

	const parsed = MaterialSchema.safeParse({ shortName, wholeName, description, icon, benefits, cons, learnMoreURL });
	if (!parsed.success) return failed("addMaterial input", parsed.error, INVALID_INPUT);

	try {
		await MaterialServe.insert(parsed.data);
	} catch (e) {
		return failed("addMaterial", e, "The material could not be saved.");
	}

	revalidatePath("/dashboard/maintainer/filaments");
	return "";
}

export async function deleteMaterial(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const shortName = data.get("shortName") as string;
	if (!shortName) return "Short name is required.";

	try {
		await MaterialServe.delete(shortName);
	} catch (e) {
		if (isStillInUse(e)) return "This material is still used by filaments and cannot be deleted.";
		return failed("deleteMaterial", e, "The material could not be deleted.");
	}

	revalidatePath("/dashboard/maintainer/filaments");
	return "";
}

export async function setFilamentInStock(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const filamentId = Number.parseInt(data.get("filament-id") as string);
	const inStock = (data.get("filament-instock") as string) === "true";

	if (Number.isNaN(filamentId)) return "Invalid filament ID.";

	try {
		await FilamentServe.setInStock(filamentId, inStock);
	} catch (e) {
		return failed("setFilamentInStock", e, "Failed to update the filament.");
	}

	revalidatePath("/dashboard/maintainer/filaments");
	return "";
}

export async function deleteFilament(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const filamentId = Number.parseInt(data.get("filament-id") as string);
	if (Number.isNaN(filamentId)) return "Invalid filament ID.";

	try {
		await FilamentServe.delete(filamentId);
	} catch (e) {
		return failed("deleteFilament", e, "Failed to delete the filament. If parts use it, archive it instead.");
	}
	revalidatePath("/dashboard/maintainer/filaments");
	return "";
}

export async function setFilamentArchived(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const filamentId = Number.parseInt(data.get("filament-id") as string);
	const isArchived = (data.get("filament-archived") as string) === "true";

	if (Number.isNaN(filamentId)) return "Invalid filament ID.";

	try {
		await FilamentServe.setArchived(filamentId, isArchived);
	} catch (e) {
		return failed("setFilamentArchived", e, "Failed to update the filament.");
	}
	revalidatePath("/dashboard/maintainer/filaments");
	return "";
}

export async function editManufacturingMethod(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const shortName = (data.get("shortName") as string)?.trim();
	const wholeName = (data.get("wholeName") as string)?.trim();
	const description = (data.get("description") as string) ?? "";
	const icon = (data.get("icon") as string) || null;
	const benefits = ((data.get("benefits") as string) ?? "").split(",").map(s => s.trim()).filter(Boolean);
	const cons = ((data.get("cons") as string) ?? "").split(",").map(s => s.trim()).filter(Boolean);
	const learnMoreURL = (data.get("learnMoreURL") as string) || undefined;
	const company = (data.get("company") as string) || undefined;
	const unit = (data.get("unit") as string) || "g";

	if (!shortName || !wholeName) return "Short name and whole name are required.";
	if (learnMoreURL !== undefined && !HttpUrlSchema.safeParse(learnMoreURL).success) return "The learn more link must be an http or https URL.";

	const parsed = ManufacturingMethodSchema.safeParse({ shortName, wholeName, description, icon, benefits, cons, learnMoreURL, company, unit });
	if (!parsed.success) return failed("editManufacturingMethod input", parsed.error, INVALID_INPUT);

	try {
		await ManufacturingMethodServe.update(parsed.data);
	} catch (e) {
		return failed("editManufacturingMethod", e, "The manufacturing method could not be saved.");
	}

	revalidatePath("/dashboard/maintainer/filaments");
	return "";
}

export async function editMaterial(
	prevState: string,
	data: FormData
): Promise<string> {
	if (!(await staffSession())) return NO_ACCESS;

	const shortName = (data.get("shortName") as string)?.trim();
	const wholeName = (data.get("wholeName") as string)?.trim();
	const description = (data.get("description") as string) ?? "";
	const icon = (data.get("icon") as string) || null;
	const benefits = ((data.get("benefits") as string) ?? "").split(",").map(s => s.trim()).filter(Boolean);
	const cons = ((data.get("cons") as string) ?? "").split(",").map(s => s.trim()).filter(Boolean);
	const learnMoreURL = (data.get("learnMoreURL") as string) || undefined;

	if (!shortName || !wholeName) return "Short name and whole name are required.";
	if (learnMoreURL !== undefined && !HttpUrlSchema.safeParse(learnMoreURL).success) return "The learn more link must be an http or https URL.";

	const parsed = MaterialSchema.safeParse({ shortName, wholeName, description, icon, benefits, cons, learnMoreURL });
	if (!parsed.success) return failed("editMaterial input", parsed.error, INVALID_INPUT);

	try {
		await MaterialServe.update(parsed.data);
	} catch (e) {
		return failed("editMaterial", e, "The material could not be saved.");
	}

	revalidatePath("/dashboard/maintainer/filaments");
	return "";
}

export async function editFilament(
	prevState: string,
	data: FormData
): Promise<{ error: string | null }> {
	if (!(await staffSession())) return { error: NO_ACCESS };

	const filamentId = Number.parseInt(data.get("filament-id") as string);
	const colorName = data.get("filament-colorName") as string;
	const monoColor = (data.get("filament-mono-color") as string) || undefined;
	const diColorA = (data.get("filament-di-colorA") as string) || undefined;
	const diColorB = (data.get("filament-di-colorB") as string) || undefined;
	const costRaw = (data.get("filament-material-cost") as string)?.trim();
	const costInDollars = costRaw ? Number.parseFloat(costRaw) : 0;
	const leadTimeInDays = Number.parseInt(data.get("filament-lead-time-in-days") as string);
	const description = (data.get("filament-details") as string) ?? "";

	if (Number.isNaN(filamentId)) return { error: "Invalid filament ID." };
	if (!colorName) return { error: "Color name is required." };
	if (Number.isNaN(costInDollars) || Number.isNaN(leadTimeInDays))
		return { error: "Invalid cost or lead time." };
	const inputError = filamentInputError(costInDollars, leadTimeInDays, [monoColor, diColorA, diColorB]);
	if (inputError) return { error: inputError };

	const colorParsed = SwatchConfigurationSchema.safeParse({
		name: colorName,
		monoColor,
		diColor: diColorA && diColorB ? { colorA: diColorA, colorB: diColorB } : undefined,
	});
	if (!colorParsed.success)
		return { error: "Invalid color configuration." };

	try {
		await FilamentServe.update({
			id: filamentId,
			color: colorParsed.data,
			costPerGramInCents: dollarsToCents(costInDollars),
			leadTimeInDays,
			description,
		});
	} catch (e) {
		return { error: failed("editFilament", e, "The filament could not be saved.") };
	}

	revalidatePath("/dashboard/maintainer/filaments");
	return { error: null };
}

const postProjectShowcaseSchema = z.object({
	title: z.string().max(200),
	description: z.string().max(5000),
	author: z.string().max(200),
});

/**
 * The showcase code throws a few deliberate messages about the uploaded image ("The image must be ...").
 * Those are safe to show. Anything else (database errors, file paths) is logged and replaced.
 */
function showcaseFailure(error: unknown): string {
	if (error instanceof Error && error.message.startsWith("The image ")) return error.message;
	return failed("showcase", error, "The project could not be saved. Please try again.");
}
export async function postProjectShowcase(prevState: APIData<{}>, data: FormData) {
	if (!(await staffSession())) return resUnauthorized();

	const parsedData = postProjectShowcaseSchema.safeParse({
		title: data.get("title"),
		description: data.get("description"),
		author: data.get("author")
	});
	if (!parsedData.success) return resError(failed("postProjectShowcase input", parsedData.error, INVALID_INPUT));

	const image = data.get("image") as File;

	try {
		await ProjectSpotlightServe.insertProjectShowcase(parsedData.data, image);
	}
	catch (ex) {
		return resError(showcaseFailure(ex));
	}
	revalidatePath("/project-spotlight");
	return resOk();
}

export async function deleteProjectShowcase(prevState: APIData<{}>, data: FormData) {
	if (!(await staffSession())) return resUnauthorized();

	const parsedData = z.string().safeParse(data.get("projectId"));

	if (!parsedData.success) return resError(failed("deleteProjectShowcase input", parsedData.error, INVALID_INPUT));

	try {
		await ProjectSpotlightServe.deleteProjectShowcase(parsedData.data);
	}
	catch (ex) {
		return resError(showcaseFailure(ex));
	}
	revalidatePath("/project-spotlight");
	return resOk();
}

const editProjectShowcaseSchema = postProjectShowcaseSchema.partial().and(z.object({ id: z.string() }));
export async function editProjectShowcase(prevState: APIData<{}>, data: FormData) {
	if (!(await staffSession())) return resUnauthorized();

	console.log(data);

	const parsedData = editProjectShowcaseSchema.safeParse({
		title: data.get("title"),
		description: data.get("description"),
		author: data.get("author"),
		id: data.get("projectId")
	});
	if (!parsedData.success) return resError(failed("editProjectShowcase input", parsedData.error, INVALID_INPUT));

	let dataToUpdated: Omit<Partial<ProjectSpotlight>, "id" | "hasImage"> & { id: ProjectSpotlight["id"] } = {
		id: parsedData.data!.id
	};

	if (parsedData.data?.author != undefined) dataToUpdated.author = parsedData.data.author;
	if (parsedData.data?.description != undefined) dataToUpdated.description = parsedData.data.description;
	if (parsedData.data?.title != undefined) dataToUpdated.title = parsedData.data.title;

	try {
		await ProjectSpotlightServe.editProjectShowcase(dataToUpdated);
	}
	catch (ex) {
		return resError(showcaseFailure(ex));
	}
	revalidatePath("/project-spotlight");
	return resOk();
}
