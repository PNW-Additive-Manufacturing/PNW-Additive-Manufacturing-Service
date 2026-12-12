import { serveMaintainerSession } from "@/app/api/util/SessionHelper";
import getConfig from "@/app/getConfig";
import { AccountPermission } from "@/app/Types/Account/Account";
import { makeQuotePDF, QuoteSchema } from "ams-pdf";
import MemoryStream from "memorystream";
import { NextRequest, NextResponse } from "next/server";
import "server-only";

const appConfig = getConfig();

const MAX_QUOTE_BODY_CHARACTERS = 200000;

export async function POST(req: NextRequest): Promise<NextResponse> {
    try {
        await serveMaintainerSession();
    } catch (error) {
        return NextResponse.redirect(appConfig.joinHostURL("/user/login"));
    }

    const content = await req.text();

    // A quote of 200 items is a few tens of kilobytes. Refuse anything far beyond that before parsing it.
    if (content.length > MAX_QUOTE_BODY_CHARACTERS) return new NextResponse("The quote is too large.", { status: 413 });

    let quote;
    try {
        quote = QuoteSchema.parse(JSON.parse(content));
    } catch {
        return new NextResponse("The quote is not valid.", { status: 400 });
    }

    const generatedPDF = new MemoryStream();

    const beganAt = Date.now();

    await makeQuotePDF(quote, generatedPDF);

    const endedAt = Date.now();

    console.log("PDF Generation Time", (endedAt - beganAt), "ms");

    return new NextResponse(generatedPDF as any, {
        headers: {
            "Content-Disposition": `attachment; filename="quote.pdf"`,
            "content-type": "application/pdf"
        }
    });
}