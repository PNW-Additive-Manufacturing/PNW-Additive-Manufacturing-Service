import db from "@/app/api/Database";
import { getModelPath } from "@/app/files";
import getConfig from "@/app/getConfig";
import fs from "fs";
import path from "path";
import postgres from "postgres";
import "server-only";

const envConfig = getConfig();

export interface ModelFileRef {
	modelId: string;
	ownerEmail: string;
}

/** The path of a model file, or null when it would fall outside the model directory. */
function safeModelPath(ref: ModelFileRef): string | null {
	const modelDir = path.resolve(envConfig.uploadModelDir) + path.sep;
	const resolved = path.resolve(getModelPath(ref.ownerEmail, ref.modelId));

	return resolved.startsWith(modelDir) ? resolved : null;
}

/**
 * Finds the models that only this request uses: the models of its parts that no other
 * request's part points to. Call it BEFORE the request is deleted, because the parts are
 * what links the request to its models, and they go with the request.
 */
export async function findModelsOnlyUsedByRequest(requestId: number, dbContext?: postgres.Sql<{}>): Promise<ModelFileRef[]> {
	const sql = dbContext ?? db;

	const rows = await sql`
		SELECT m.Id, m.OwnerEmail
		FROM Model m
		WHERE m.Id IN (SELECT ModelId FROM Part WHERE RequestId=${requestId})
			AND NOT EXISTS (SELECT 1 FROM Part p WHERE p.ModelId=m.Id AND p.RequestId<>${requestId})`;

	return rows.map((r) => ({ modelId: r.id as string, ownerEmail: r.owneremail as string }));
}

/** Finds every model an account owns. Call it BEFORE the account is deleted. */
export async function findModelsOwnedByAccount(accountEmail: string, dbContext?: postgres.Sql<{}>): Promise<ModelFileRef[]> {
	const sql = dbContext ?? db;

	const rows = await sql`SELECT Id, OwnerEmail FROM Model WHERE OwnerEmail=${accountEmail}`;

	return rows.map((r) => ({ modelId: r.id as string, ownerEmail: r.owneremail as string }));
}

/**
 * Removes the files of these models from the upload directory. A file that is already gone is
 * not an error, and a path that would leave the model directory is skipped. Returns how many
 * files were removed. Never throws, so a cleanup problem cannot undo a cancel or a delete that
 * already happened. Call it AFTER the database change succeeded.
 *
 * With markPurged (the default) the model rows that still exist are flagged IsPurged, which is
 * what the daily purge does, so the pages show the model as no longer available.
 */
export async function deleteModelFiles(models: ModelFileRef[], markPurged = true): Promise<number> {
	let removed = 0;

	for (const ref of models) {
		try {
			const filePath = safeModelPath(ref);
			if (filePath === null) {
				console.error(`[model cleanup] Refused a path outside the model directory for model ${ref.modelId}`);
				continue;
			}

			if (fs.existsSync(filePath)) {
				fs.rmSync(filePath, { force: true });
				removed++;
			}
		} catch (error) {
			console.error(`[model cleanup] Could not remove the file of model ${ref.modelId}`, error);
		}
	}

	if (markPurged && models.length > 0) {
		try {
			await db`UPDATE Model SET IsPurged=true WHERE Id IN ${db(models.map((m) => m.modelId))}`;
		} catch (error) {
			console.error("[model cleanup] Could not flag the models as purged", error);
		}
	}

	return removed;
}
