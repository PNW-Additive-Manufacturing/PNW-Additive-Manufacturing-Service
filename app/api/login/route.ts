import { NextRequest, NextResponse } from "next/server";
import { resError, resOk, resOkData } from "../APIResponse";
import { attemptLogin, UNVERIFIED_LOGIN_MESSAGE, UNVERIFIED_LOGIN_RECENT_MESSAGE } from "../util/AccountHelper";
import { getClientIp, TOO_MANY_LOGIN_ATTEMPTS_FROM_IP } from "../util/IpThrottle";
import { z } from "zod";
import { TOO_MANY_LOGIN_ATTEMPTS } from "../util/LoginThrottle";

const loginSchema = z.object({
    email: z.string().email(),
    password: z.string()
});
export async function POST(request: NextRequest): Promise<NextResponse> {

    if (request.method != "POST") return new NextResponse(null, { status: 405 });

    const schema = loginSchema.safeParse(await request.json());
    if (!schema.success) return NextResponse.json(resError(schema.error.toString()));
    
    try
    {
        const token = await attemptLogin(schema.data!.email, schema.data!.password, getClientIp(request.headers));

        return NextResponse.json(resOkData({ token }));
    }
    catch (error)
    {
        if (error instanceof Error && error.message === TOO_MANY_LOGIN_ATTEMPTS) {
            return NextResponse.json(resError(TOO_MANY_LOGIN_ATTEMPTS), { status: 429 });
        }
        if (error instanceof Error && error.message === TOO_MANY_LOGIN_ATTEMPTS_FROM_IP) {
            return NextResponse.json(resError(TOO_MANY_LOGIN_ATTEMPTS_FROM_IP), { status: 429 });
        }
        if (error instanceof Error && (error.message === UNVERIFIED_LOGIN_MESSAGE || error.message === UNVERIFIED_LOGIN_RECENT_MESSAGE)) {
            return NextResponse.json(resError(error.message));
        }
        return NextResponse.json(resError("Incorrect email or password!"));
    }
}
