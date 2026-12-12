import * as APIResponse from "@/app/api/APIResponse";
import { AccountPermission } from "@/app/Types/Account/Account";
import { RequestServe } from "@/app/Types/Request/RequestServe";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { serveRequiredSession } from "../util/SessionHelper";

const requestQuerySchema = z.object({
	accountEmail: z.string().email().optional(),
	requestedAfter: z.date().optional(),
	includeFulfilled: z.boolean().default(false),
	requestsPerPage: z.number().int().min(1).max(100).default(10),
	page: z.number().int().min(1).max(100000).default(1)
});
export async function POST(request: NextRequest): Promise<NextResponse> {
	// Refuses a missing, ended or banned session.
	const JWT = await serveRequiredSession().catch(() => null);
	if (JWT === null) return new NextResponse(JSON.stringify(APIResponse.resUnauthorized()), { status: 401 });

	const queryData = requestQuerySchema.safeParse(await request.json());
	if (!queryData.success)
		return new NextResponse(
			JSON.stringify(
				APIResponse.resError(
					`Query does not match the required Schema: ${queryData.error}`
				)
			),
			{ status: 404 }
		);

	if (
		queryData.data.accountEmail !== JWT.email &&
		JWT.permission === AccountPermission.User
	) {
		// A regular user cannot access requests other than theirs!
		return new NextResponse(JSON.stringify(APIResponse.resUnauthorized()), {
			status: 401
		});
	}

	const requests = await RequestServe.query(queryData.data);
	return new NextResponse(
		JSON.stringify(APIResponse.resOkData({ requests: requests })),
		{
			status: 200
		}
	);
}
