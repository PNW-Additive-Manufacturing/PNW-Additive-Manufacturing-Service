import z from "zod";
import { IconStringSchema } from "./IconString";

/**
 * A link shown to customers. Only http and https are allowed:
 * z.string().url() on its own also accepts javascript: URLs.
 */
export const HttpUrlSchema = z.string().url().max(2048).refine((url) => /^https?:\/\//i.test(url), "Only http and https links are allowed");

/**
 * For values read back from the database. A stored link that is not valid is dropped,
 * instead of failing the parse of the whole row: one bad value used to take every page
 * that lists filaments down.
 */
export function httpUrlOrUndefined(value: unknown): string | undefined {
    if (value == null || value === "") return undefined;
    const parsed = HttpUrlSchema.safeParse(value);
    if (!parsed.success) {
        console.error("Ignoring a stored learn more link that is not a valid http(s) URL:", JSON.stringify(value).slice(0, 200));
        return undefined;
    }
    return parsed.data;
}

export const ItemSchema = z.object({

    shortName: z.string(),
    wholeName: z.string(),
    description: z.string(),
    icon: IconStringSchema.optional().nullable(),
    benefits: z.string().array(),
    cons: z.string().array(),
    learnMoreURL: HttpUrlSchema.optional()

});

export type Item = z.infer<typeof ItemSchema>;