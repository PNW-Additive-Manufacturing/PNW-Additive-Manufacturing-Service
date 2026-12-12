import { serveMaintainerSession } from "@/app/api/util/SessionHelper";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resError, resUnauthorized } from "../../APIResponse";
import { controlMachine, printOnMachine } from "../farmServ";
import { PrinterIdentifierSchema } from "../farmServ";

const controlSchema = z.object({
	identifier: PrinterIdentifierSchema,
	action: z.enum(["start", "pause", "stop", "resume"]),
	fileToPrint: z.string().min(1).max(255).optional()
});

/**
 * POST /api/farm/control   body: { identifier, action, fileToPrint? }
 *
 * This was a GET. A GET that changes something can be triggered by any other site with a
 * plain link, because the browser sends the session cookie along. It also had no check of
 * its own and relied on middleware alone.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
	try {
		await serveMaintainerSession();
	} catch {
		return NextResponse.json(resUnauthorized(), { status: 401 });
	}

	const parsed = controlSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return NextResponse.json(resError("identifier and action are required, action is one of start, pause, stop, resume."), { status: 400 });

	if (parsed.data.action === "start") {
		if (parsed.data.fileToPrint == undefined) return NextResponse.json(resError("fileToPrint must be provided!"), { status: 400 });

		return NextResponse.json(await printOnMachine(parsed.data.identifier, parsed.data.fileToPrint));
	}

	return NextResponse.json(await controlMachine(parsed.data.identifier, parsed.data.action));
}
