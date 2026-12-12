import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import fs from "fs";
import { getProjectShowcaseAttachmentPath } from "@/app/files";
import getConfig from "@/app/getConfig";
import db from "@/app/api/Database";

const envConfig = getConfig();

const projectShowcaseAttachmentDownloadSchema = z.object({
    attachmentId: z.string().uuid()
});
export async function GET(request: NextRequest): Promise<NextResponse> {
    const parsedData = projectShowcaseAttachmentDownloadSchema.safeParse({
        attachmentId: request.nextUrl.searchParams.get("attachmentId")
    });
    if (!parsedData.success) return new NextResponse(null, { status: 400 });

    // realpath throws for a file that does not exist; that is a 404, not a server error.
    let attachmentPath: string;
    try {
        attachmentPath = await fs.promises.realpath(getProjectShowcaseAttachmentPath(parsedData.data.attachmentId));
    } catch {
        return new NextResponse(null, { status: 404 });
    }
    if (!attachmentPath.startsWith(envConfig.uploadProjectShowcaseAttachmentsDir)) {
        return new NextResponse(null, { status: 404 });
    }

    // Serve only attachments that still have a row. A file left on disk after its showcase
    // was deleted must not stay public.
    const known = await db`SELECT FileName FROM ProjectSpotlightAttachment WHERE Id=${parsedData.data.attachmentId}`;
    if (known.length === 0) return new NextResponse(null, { status: 404 });

    // The stored name is shown to the browser, so quotes, line breaks and other odd characters are removed.
    const downloadName = String(known[0].filename ?? "").replace(/[^A-Za-z0-9._ -]+/g, "_").trim().slice(0, 100) || "attachment";

    try {
        const bufferedData = fs.readFileSync(attachmentPath);

        return new NextResponse(bufferedData as any, {
            headers: {
                "cache-control": "max-age=3600",
                "content-type": "application/octet-stream",
                "content-disposition": `attachment; filename="${downloadName}"`,
                "x-content-type-options": "nosniff"
            }
        });
    }
    catch (ex) {
        return new NextResponse(null, { status: 404 });
    }

}
