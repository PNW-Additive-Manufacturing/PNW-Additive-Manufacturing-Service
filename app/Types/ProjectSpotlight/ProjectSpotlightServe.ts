// @ts-nocheck

import db from "@/app/api/Database";
import { getProjectShowcaseAttachmentPath, getProjectShowcaseImagePath } from "@/app/files";
import fs from "fs";
import DOMPurify from "isomorphic-dompurify";
import path from "path";
import postgres from "postgres";
import { ProjectSpotlight, ProjectSpotlightAttachment, ProjectSpotlightWithAttachments } from "./ProjectSpotlight";

const MAX_SHOWCASE_IMAGE_BYTES = 10000000;

/** True when the bytes start like a JPEG, PNG, GIF or WebP file. */
function looksLikeImage(bytes: Buffer): boolean {
    const hex = bytes.subarray(0, 12).toString("hex");
    return hex.startsWith("ffd8ff") || hex.startsWith("89504e470d0a1a0a") || hex.startsWith("47494638")
        || (hex.startsWith("52494646") && hex.slice(16, 24) === "57454250");
}

export default class ProjectSpotlightServe
{
    private static projectShowcaseFromSQL(row: postgres.Row): ProjectSpotlight
    {
        return {
            id: row.id,
            title: row.title,
            author: row.author,
            description: row.description,
            hasImage: row.hasimage,
            createdAt: row.createdat as Date
        };  
    }

    private static projectAttachmentFromSQL(row: postgres.Row): ProjectSpotlightAttachment
    {
        return {
            id: row.id,
            projectId: row.projectid,
            downloadCount: row.downloadcount,
            fileName: row.filename
        }
    }

    public static async queryAllProjectShowcases(): Promise<ProjectSpotlight[]>
    {
        const showcases = await db`SELECT * FROM ProjectSpotlight ORDER BY CreatedAt DESC`;

        return showcases.map<ProjectSpotlight>((s) => ProjectSpotlightServe.projectShowcaseFromSQL(s));
    }

    public static async queryProjectShowcase(title: string): Promise<ProjectSpotlight | null>
    {
        const showcase = await db`SELECT * FROM ProjectSpotlight WHERE title=${title}`;

        return showcase.length > 0 ? ProjectSpotlightServe.projectShowcaseFromSQL(showcase[0]) : null;
    }

    public static async withAttachments(project: ProjectSpotlight): Promise<ProjectSpotlightWithAttachments>
    {
        const attachmentsQuery = await db`SELECT * FROM ProjectSpotlightAttachment WHERE ProjectId=${project.id}`;

        const attachments = attachmentsQuery.map(r => ProjectSpotlightServe.projectAttachmentFromSQL(r));

        return Object.assign(project, { attachments: attachments }) as ProjectSpotlightWithAttachments;
    }

    public static async withManyAttachments(projects: ProjectSpotlight[])
    {
        for (let project of projects)
        {
            await ProjectSpotlightServe.withAttachments(project);
        }
    }

    public static async insertProjectShowcase(data: Omit<ProjectSpotlight, "id" | "hasImage" | "createdAt">, image: File)
    {
        const purifiedTitle = DOMPurify.sanitize(data.title);
        const purifiedDescription = DOMPurify.sanitize(data.description);
        const purifiedAuthor = DOMPurify.sanitize(data.author!);

        await db.begin(async transaction => {

            const result = await transaction`INSERT INTO 
                ProjectSpotlight (Title, Description, Author, HasImage)
                VALUES (${purifiedTitle}, ${purifiedDescription}, ${purifiedAuthor}, ${image == null ? false : true})
                RETURNING Id`;

            const projectId = result.at(0)?.id as string;

            if (image != undefined)
            {
                const buffer = Buffer.from(await image.arrayBuffer());

                // The file is served to every visitor as an image, so it must be one.
                if (!looksLikeImage(buffer)) throw new Error("The image must be a JPEG, PNG, WebP or GIF file.");
                if (buffer.length > MAX_SHOWCASE_IMAGE_BYTES) throw new Error("The image can be at most 10 MB.");
    
                const imagePath = getProjectShowcaseImagePath(projectId);
    
                fs.mkdirSync(path.dirname(imagePath), {
                    recursive: true
                });

                fs.writeFileSync(imagePath, buffer as any);
            }
        });
    }

    public static async deleteProjectShowcase(projectId: string)
    {
        await db.begin(async transaction => {

            // Collect the attachment ids first: the delete below removes their rows by cascade,
            // and their files would otherwise stay on disk and stay downloadable for good.
            const attachments = await transaction`SELECT Id FROM ProjectSpotlightAttachment WHERE ProjectId=${projectId}`;

            await transaction`DELETE FROM ProjectSpotlight WHERE Id=${projectId}`;

            // force: a showcase posted without an image has no file, and that must not stop the delete.
            fs.rmSync(getProjectShowcaseImagePath(projectId), { force: true });
            for (const attachment of attachments)
            {
                fs.rmSync(getProjectShowcaseAttachmentPath(attachment.id as string), { force: true });
            }

        });
    }

    // We do not supporting changing the image at the moment.
    public static async editProjectShowcase(project: Omit<Partial<ProjectSpotlight>, "hasImage">)
    {
        // The create path sanitizes these three fields. The edit path must do the same.
        for (const field of ["title", "description", "author"])
        {
            if (typeof project[field] === "string") project[field] = DOMPurify.sanitize(project[field]);
        }

        await db.begin(async transaction => {

            const keys = (Object.entries(project)
                .filter((key, value) => value != undefined)
                .map(e => e[0]) as string[])
                .filter(k => k != "id");

            // console.log(keys, project);

            await transaction`UPDATE ProjectSpotlight SET ${transaction(project as any, keys)} WHERE Id=${project.id}`;
        });
    }
}