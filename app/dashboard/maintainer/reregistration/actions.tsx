"use server";

import { APIData, resError, resOk, resOkData, resUnauthorized } from "@/app/api/APIResponse";
import { serveAdminSession } from "@/app/api/util/SessionHelper";
import { makeHashedRegistrationSpan, RegistrationSpanIDSchema, RegistrationSpanSchema } from "@/app/Types/RegistrationSpan/RegistrationSpan";
import { addRegistrationSpan, deleteAccountInRegistrationSpan, queryRegistrationSpanEntries, updateRegistrationSpan } from "@/app/Types/RegistrationSpan/RegistrationSpanServe";
import { revalidatePath } from "next/cache";
import { z } from "zod";

/**
 * Runs an action body and turns any failure into a fixed message. The error text of a
 * failed database call names tables and constraints, so it is logged here and not returned.
 */
async function resAttemptAsync<D extends Record<string, any>>(fun: () => Promise<APIData<D>>): Promise<APIData<D>> {
    try {
        return await fun();
    }
    catch (error) {
        console.error("[reregistration]", error);
        if (error instanceof z.ZodError) return resError("Some of the values are not valid.");
        return resError("Something went wrong. Please try again.");
    }
}

const RegistrationSpanSchemaWithoutId = RegistrationSpanSchema.omit({ id: true });

export async function actionAddRegistrationSpan(formData: FormData) {

    const JWT = await serveAdminSession().catch(() => null);

    return resAttemptAsync(async () => {

        // Auth
        if (JWT === null) return resUnauthorized();

        // Parse formData
        const spanToAddWithoutId = RegistrationSpanSchemaWithoutId.parse(Object.fromEntries(formData)); // Convert formData from class to Record<string, any>
        // Complete Span by generating the hash.
        const spanToAdd = makeHashedRegistrationSpan(spanToAddWithoutId);

        // Insert span into database
        await addRegistrationSpan(spanToAdd);

        revalidatePath("/");

        return resOk();

    });
}

const ActionDeleteRegistrationSpanSchema = z.object({ spanId: RegistrationSpanIDSchema });

export async function actionDeleteRegistrationSpan(formData: FormData) {
    const JWT = await serveAdminSession().catch(() => null);

    return resAttemptAsync(async () => {

        // Auth
        if (JWT === null) return resUnauthorized();

        // Parse formData
        const actionData = ActionDeleteRegistrationSpanSchema.parse(Object.fromEntries(formData));

        // Insert span into database
        await deleteAccountInRegistrationSpan(actionData.spanId);

        revalidatePath("/");

        return resOk();

    });
}

const ActionUpdateRegistrationSpanSchema = z.object({
    spanId: RegistrationSpanIDSchema,
    name: z.string().min(1),
    beginAt: z.coerce.date(),
    endAt: z.coerce.date(),
});

export async function actionUpdateRegistrationSpan(formData: FormData) {
    const JWT = await serveAdminSession().catch(() => null);

    return resAttemptAsync(async () => {
        if (JWT === null) return resUnauthorized();

        const { spanId, name, beginAt, endAt } = ActionUpdateRegistrationSpanSchema.parse(Object.fromEntries(formData));

        await updateRegistrationSpan(spanId, name, beginAt, endAt);

        revalidatePath("/");

        return resOk();
    });
}

// TODO: Add pagination.
const ActionFetchRegistrationSpanEntriesSchema = z.object({ spanId: RegistrationSpanIDSchema });

export async function actionFetchRegistrationSpanEntries(formData: FormData) {

    const JWT = await serveAdminSession().catch(() => null);

    return await resAttemptAsync(async () => {

        // Auth
        if (JWT === null) return resUnauthorized();

        // Parse formData
        const actionData = ActionFetchRegistrationSpanEntriesSchema.parse(Object.fromEntries(formData));

        // Query entries from database
        const entries = await queryRegistrationSpanEntries(actionData.spanId);

        return resOkData({ entries });

    });
}