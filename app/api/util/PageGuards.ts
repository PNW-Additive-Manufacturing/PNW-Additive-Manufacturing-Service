import "server-only";

import { AccountPermission } from "@/app/Types/Account/Account";
import { redirect } from "next/navigation";
import { serveOptionalSession, SessionUser } from "./SessionHelper";

/**
 * Guards for pages.
 *
 * A layout is not a guard: it does not run for server actions or route handlers, and Next
 * may skip it on client side navigation. So every protected page calls one of these as its
 * first statement, before it loads any data.
 *
 * They redirect instead of throwing an error. redirect() works by throwing, so never call
 * these inside a try whose catch swallows errors.
 */
export async function requireSessionPage(): Promise<SessionUser> {
	const session = await serveOptionalSession();
	if (!session) redirect("/user/login");
	if (session.isBanned) redirect("/user/banned");
	return session;
}

/** Maintainers and admins only. Everyone else goes to their own dashboard. */
export async function requireStaffPage(): Promise<SessionUser> {
	const session = await requireSessionPage();
	if (session.permission === AccountPermission.User) redirect("/dashboard/user");
	return session;
}

/** Admins only. */
export async function requireAdminPage(): Promise<SessionUser> {
	const session = await requireSessionPage();
	if (session.permission !== AccountPermission.Admin) redirect("/dashboard/user");
	return session;
}
