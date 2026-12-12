import db from "@/app/api/Database";
import postgres from "postgres";
import { ManufacturingMethod, ManufacturingMethodSchema } from "./ManufacturingMethod";
import { httpUrlOrUndefined } from "../Item";

export default class ManufacturingMethodServe {
	public static fromSQLRow(row: postgres.Row): ManufacturingMethod {
		return ManufacturingMethodSchema.parse({
			shortName: row.shortname,
			wholeName: row.wholename,
			description: row.description ?? "",
			icon: row.icon ?? undefined,
			benefits: row.benefits ?? [],
			cons: row.cons ?? [],
			learnMoreURL: httpUrlOrUndefined(row.learnmoreurl),
			company: row.company ?? undefined,
			unit: row.unit ?? "g",
		});
	}

	public static async queryAll(): Promise<ManufacturingMethod[]> {
		const rows = await db`SELECT * FROM ManufacturingMethod ORDER BY ShortName ASC`;
		// A row that does not match the schema is logged and skipped, so one bad row cannot take down every page.
		return rows.flatMap((row) => {
			try {
				return [ManufacturingMethodServe.fromSQLRow(row)];
			} catch (error) {
				console.error(`Skipping manufacturing method "${row.shortname}", it does not match the schema:`, error);
				return [];
			}
		});
	}

	public static async insert(method: Omit<ManufacturingMethod, never>): Promise<void> {
		await db`
			INSERT INTO ManufacturingMethod (ShortName, WholeName, Description, Icon, Benefits, Cons, LearnMoreURL, Company, Unit)
			VALUES (
				${method.shortName}, ${method.wholeName}, ${method.description},
				${method.icon ?? null}, ${method.benefits}, ${method.cons},
				${method.learnMoreURL ?? null}, ${(method as any).company ?? null}, ${(method as any).unit ?? "g"}
			)
			ON CONFLICT (ShortName) DO NOTHING
		`;
	}

	public static async update(method: ManufacturingMethod): Promise<void> {
		await db`
			UPDATE ManufacturingMethod SET
				WholeName = ${method.wholeName},
				Description = ${method.description},
				Icon = ${method.icon ?? null},
				Benefits = ${method.benefits},
				Cons = ${method.cons},
				LearnMoreURL = ${method.learnMoreURL ?? null},
				Company = ${(method as any).company ?? null},
				Unit = ${(method as any).unit ?? "g"}
			WHERE ShortName = ${method.shortName}
		`;
	}

	public static async delete(shortName: string): Promise<void> {
		await db`DELETE FROM ManufacturingMethod WHERE ShortName = ${shortName}`;
	}
}
