import { readSessionToken } from "@/app/api/util/SessionToken";
import { NextRequest, NextResponse } from "next/server";
import { resUnauthorized } from "../APIResponse";

export default async function farmMiddleware(
	request: NextRequest
): Promise<Response> {
	// Middleware cannot reach the database, so it can only tell that a signed token exists.
	// It does not trust the role or ban flag inside it: every farm route handler calls
	// serveMaintainerSession(), which reads role, ban flag and session version from the database.
	const jwtPayload = await readSessionToken();
	if (jwtPayload == null)
		return NextResponse.json(resUnauthorized(), { status: 401 });

	return NextResponse.next();
}
