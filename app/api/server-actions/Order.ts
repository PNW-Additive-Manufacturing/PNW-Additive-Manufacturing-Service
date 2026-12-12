"use server";

import fs from "fs";
import path from "path";

import { serveRequiredSession, serveVerifiedSession } from "@/app/api/util/SessionHelper";
import { redirect } from "next/navigation";

import db from "@/app/api/Database";
import { getModelPath } from "@/app/files";
import AccountServe from "@/app/Types/Account/AccountServe";
import FilamentServe from "@/app/Types/Filament/FilamentServe";
import { queryActiveRegistrationSpan } from "@/app/Types/RegistrationSpan/RegistrationSpanServe";
import { RequestServe } from "@/app/Types/Request/RequestServe";
import { addDays } from "@/app/utils/TimeUtils";
import { maintainerRequestReceived, sendEmail, sendRequestEmail } from "../util/Mail";
import { checkStorageQuota } from "../util/StorageQuota";

const uploadDir = path.join(process.cwd(), "uploads", "stl");

export type SubmitOrderResult = { error: string } | undefined;

// Bounds on the size of one order. Each part is a database row, a line on the receipt PDF
// and a card on the order page, so an order with thousands of parts slows all three.
const MAX_MODELS_PER_ORDER = 50;
const MAX_PARTS_PER_ORDER = 100;

/**
 * True when the bytes look like an STL file.
 * A binary STL is an 80 byte header, a 4 byte triangle count, then exactly 50 bytes per
 * triangle, so the count has to match the size of the file.
 * A text STL starts with "solid" and has at least one facet with a vertex.
 */
function looksLikeSTL(bytes: Buffer): boolean {
	if (bytes.length >= 84) {
		const triangleCount = bytes.readUInt32LE(80);
		if (triangleCount > 0 && 84 + triangleCount * 50 === bytes.length) return true;
	}
	const start = bytes.subarray(0, 512).toString("latin1").trimStart().toLowerCase();
	if (!start.startsWith("solid")) return false;
	const text = bytes.toString("latin1").toLowerCase();
	return text.includes("facet") && text.includes("vertex");
}

export async function submitOrder(formData: FormData): Promise<SubmitOrderResult> {
	// Authenticate
	let account;
	try {
		const payload = await serveVerifiedSession();
		account = (await AccountServe.queryByEmail(payload!.email))!;
		if (account == undefined) throw new Error("Account is null!");
	} catch {
		return redirect("/user/login");
	}

	// Parse fields
	const orderName = (formData.get("orderName") as string)?.trim();
	const requiredByRaw = formData.get("requiredBy") as string;
	const comments = (formData.get("comments") as string) || null;
	const models = formData.getAll("models") as File[];
	const modelIndexes = formData.getAll("modelIndex") as string[];
	const filamentIds = formData.getAll("filamentId") as string[];
	const quantities = formData.getAll("quantity") as string[];
	const partNames = formData.getAll("partName") as string[];
	const specialInstructions = formData.getAll("specialInstruction") as string[];

	if (!orderName || orderName.length === 0)
		return { error: "Order name is required." };
	if (!requiredByRaw)
		return { error: "Required-by date is required." };

	const requiredBy = new Date(requiredByRaw);
	const now = new Date();
	if (isNaN(requiredBy.getTime()))
		return { error: "Invalid required-by date." };
	if (requiredBy <= now)
		return { error: "Required-by date must be in the future." };

	const activeSpan = await queryActiveRegistrationSpan(now);
	if (!activeSpan)
		return { error: "The Additive Manufacturing Lab is not currently accepting requests." };

	if (models.length === 0)
		return { error: "You must upload at least one model." };

	if (models.length > MAX_MODELS_PER_ORDER)
		return { error: `An order can hold at most ${MAX_MODELS_PER_ORDER} model files.` };
	if (filamentIds.length > MAX_PARTS_PER_ORDER)
		return { error: `An order can hold at most ${MAX_PARTS_PER_ORDER} parts.` };
	if (orderName.length > 300)
		return { error: "The order name can be at most 300 characters." };
	if (comments != null && comments.length > 1000)
		return { error: "The comments can be at most 1000 characters." };

	for (const file of models) {
		if (!file.name.toLowerCase().endsWith(".stl"))
			return { error: `File "${file.name}" must be a .stl file.` };
		if (file.size > 20_000_000)
			return { error: `File "${file.name}" exceeds the 20 MB size limit.` };
		if (file.name.length > 256)
			return { error: "A file name can be at most 256 characters." };
		// The name alone proves nothing; look at the bytes too.
		if (!looksLikeSTL(Buffer.from(await file.arrayBuffer())))
			return { error: `File "${file.name}" is not a valid STL model.` };
	}

	// Check every part before anything is written, so the customer gets a clear message
	// and the database never has to refuse a row.
	for (let i = 0; i < filamentIds.length; i++) {
		const quantity = Number(quantities[i]);
		if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000)
			return { error: "Quantity must be a whole number from 1 to 1000." };
		const modelIndex = Number(modelIndexes[i]);
		if (!Number.isInteger(modelIndex) || modelIndex < 0 || modelIndex >= models.length)
			return { error: "A part refers to a model that was not uploaded." };
		if ((specialInstructions[i]?.trim().length ?? 0) > 500)
			return { error: "Special instructions can be at most 500 characters." };
	}

	if (filamentIds.length === 0)
		return { error: "You must configure at least one part." };

	// Validate filaments and lead times
	for (let i = 0; i < filamentIds.length; i++) {
		const filamentId = Number.parseInt(filamentIds[i]);
		const filament = await FilamentServe.queryById(filamentId);
		if (filament == undefined)
			return { error: `Selected filament (ID ${filamentId}) no longer exists.` };
		if (!filament.inStock)
			return { error: `${filament.material.shortName} – ${filament.color.name} is out of stock.` };
		if (addDays(now, filament.leadTimeInDays) > requiredBy) {
			// Warn but do not block, maintainers can adjust
		}
	}

	let requestId: number;
	let quotaError: string | null = null;

	try {
		fs.mkdirSync(uploadDir, { recursive: true });
	} catch (e: any) {
		console.error(e);
		return { error: "Server cannot create uploads folder, try again later." };
	}

	try {
		const success = await db.begin(async (sql) => {
			// Storage quota. Nothing has been inserted or written yet, so returning here
			// changes nothing. The check takes a per-account lock that is held until this
			// transaction ends, so concurrent submissions by one account run one after the
			// other and each counts the files of the ones before it. No overshoot is possible.
			const incomingBytes = models.reduce((total, file) => total + file.size, 0);
			quotaError = await checkStorageQuota(sql, account.email, incomingBytes);
			if (quotaError !== null) return false;

			// Insert the Request
			const requestRow = await sql`
				INSERT INTO Request (Name, OwnerEmail, Comments, NeedBy, FeesInCents)
				VALUES (${orderName}, ${account.email}, ${comments}, ${requiredBy}, ${0})
				RETURNING Id
			`;
			requestId = Number.parseInt(requestRow[0].id);

			const profileUploadDir = path.join(
				uploadDir,
				account.email.substring(0, account.email.indexOf("@"))
			);
			fs.mkdirSync(profileUploadDir, { recursive: true });

			// Insert each unique model file and collect id by index
			const modelIds: string[] = [];
			for (const file of models) {
				const modelRow = await sql`
					INSERT INTO Model (Name, OwnerEmail, FileSizeInBytes)
					VALUES (${file.name.replace(/\.stl$/i, "")}, ${account.email}, ${file.size})
					RETURNING Id
				`;
				const modelId: string = modelRow[0].id;
				modelIds.push(modelId);

				const buffer = Buffer.from(await file.arrayBuffer());
				const modelPath = getModelPath(account.email, modelId);
				fs.mkdirSync(path.dirname(modelPath), { recursive: true });
				fs.writeFileSync(modelPath, buffer as any);
			}

			// Insert each part
			for (let i = 0; i < filamentIds.length; i++) {
				const filamentId = Number.parseInt(filamentIds[i]);
				const modelIndex = Number.parseInt(modelIndexes[i]);
				const quantity = Number.parseInt(quantities[i]);
				const note = specialInstructions[i]?.trim() || null;

				if (quantity < 1)
					throw new Error("Quantity must be at least 1.");

				const partRow = await sql`
					INSERT INTO Part (RequestId, ModelId, Quantity, AssignedFilamentId, Note)
					VALUES (${requestId}, ${modelIds[modelIndex]}, ${quantity}, ${filamentId}, ${note})
					RETURNING Id
				`;
				if (partRow.count === 0)
					throw new Error(`Failed to insert part #${i + 1}.`);
			}

			return true;
		});

		if (quotaError !== null) return { error: quotaError };
		if (!success) return { error: "Failed to submit order." };
	} catch (e: any) {
		console.error(e);
		// The details are in the server log above. Database error text does not go to the browser.
		return { error: "The order could not be saved. Please try again, and contact the lab if it keeps failing." };
	}

	// Send emails
	try {
		const request = (await RequestServe.fetchByIDWithAll(requestId!))!;
		sendRequestEmail("received", request);

		const maintainerEmails = await AccountServe.queryMaintainerEmails();
		sendEmail(
			maintainerEmails.join(", "),
			`Request received for ${orderName} by ${account.firstName} ${account.lastName}`,
			await maintainerRequestReceived(request)
		);
	} catch (error) {
		console.error("Failed to send email:", error);
	}

	redirect(`/dashboard/user/${requestId!}`);
}
