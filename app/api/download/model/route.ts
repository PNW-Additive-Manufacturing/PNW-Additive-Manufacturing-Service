// PART MODELS WILL BE SERVED USING THIS ROUTE

import { serveRequiredSession } from "@/app/api/util/SessionHelper";
import { getModelPath } from "@/app/files";
import { AccountPermission } from "@/app/Types/Account/Account";
import ModelServe from "@/app/Types/Model/ModelServe";
import getConfig from "@/app/getConfig";
import fs from "fs";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

const envConfig = getConfig();

const modelDownloadSchema = z.object({
	modelId: z.string().uuid()
});
export async function GET(request: NextRequest): Promise<NextResponse> {
	// Refuses a missing, ended or banned session.
	const JWT = await serveRequiredSession().catch(() => null);
	if (JWT == null) return new NextResponse("Not Authenticated", { status: 401 });

	const parsedData = modelDownloadSchema.safeParse({
		modelId: request.nextUrl.searchParams.get("modelId")
	});
	if (!parsedData.success) return new NextResponse(null, { status: 400 });

	const model = await ModelServe.queryById(parsedData.data!.modelId);
	if (model == undefined) return new NextResponse(null, { status: 404 });

	const isOwner = model.ownerEmail == JWT.email;

	if (!isOwner && JWT.permission == AccountPermission.User) {
		// User does not have permission to access this resource!
		return new NextResponse("Not Authenticated", { status: 403 });
	}

	const modelPath = path.resolve(getModelPath(model.ownerEmail, parsedData.data.modelId));

	// The file must stay inside the model directory, whatever the owner's email looks like.
	if (!modelPath.startsWith(path.resolve(envConfig.uploadModelDir) + path.sep)) {
		return new NextResponse(null, { status: 404 });
	}

	let bufferedData: Buffer;
	try {
		bufferedData = await fs.promises.readFile(modelPath);
	} catch {
		// Purged or missing file. The error text names a server path, so it is not returned.
		return new NextResponse(null, { status: 404 });
	}

	// Quotes, backslashes, line breaks and other control characters cannot appear in the file name.
	const safeName = (model.name.replace(/[^A-Za-z0-9._ -]+/g, "_").trim().slice(0, 100) || "model") + ".stl";

	return new NextResponse(bufferedData as any, {
		headers: {
			"Content-Disposition": `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(model.name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 100))}.stl`,
			"content-type": "application/octet-stream",
			"X-Content-Type-Options": "nosniff",
			// A customer's model is private: it is never kept by a shared cache or stored at all.
			"Cache-Control": "private, no-store"
		}
	});
}
