import { NextRequest, NextResponse } from "next/server";
import { serveMaintainerSession } from "@/app/api/util/SessionHelper";
import { resUnauthorized } from "../../APIResponse";
import { fetchMachines } from "../farmServ";

export async function GET(request: NextRequest): Promise<NextResponse> {
	// Checked here as well as in middleware: middleware is a first filter, not the boundary.
	try {
		await serveMaintainerSession();
	} catch {
		return NextResponse.json(resUnauthorized(), { status: 401 });
	}

	const machines = await fetchMachines();

	return machines == null
		? new NextResponse(
				JSON.stringify({
					success: false,
					message: "Unable to contact the FarmAPI!"
				}),
				{ status: 500 }
		  )
		: NextResponse.json({
				success: true,
				...machines
		  });
}
