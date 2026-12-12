import AccountServe from "@/app/Types/Account/AccountServe";
import { AccountPermission } from "@/app/Types/Account/Account";
import { RequestServe } from "@/app/Types/Request/RequestServe";
import { requireSessionPage } from "@/app/api/util/PageGuards";
import { redirect } from "next/navigation";
import RequestDetails from "./RequestDetails";
import getConfig from "@/app/getConfig";
import HorizontalWrap from "@/app/components/HorizontalWrap";
import { z } from "zod";

const appConfig = getConfig();

export default async function Page({ params, searchParams }: {
	params: { id: number | string },
	searchParams: { [key: string]: string | string[] | undefined }
}) {
	// Request ids are whole numbers. Anything else never reaches the database.
	if (!/^\d{1,9}$/.test(String(params.id))) redirect("/not-found");

	// Links in our emails carry a tracking id. Record that the mail was opened, then drop it
	// from the URL. This runs before the session check on purpose: the reader may not be
	// signed in yet. The id is a random UUID and marks nothing but "seen".
	const trackingId = z.string().uuid().safeParse(searchParams["trackingId"]);
	if ("trackingId" in searchParams) {
		if (trackingId.success) await RequestServe.seenEmail(trackingId.data);
		redirect(`${appConfig.hostURL}/dashboard/user/${params.id}`);
	}

	const session = await requireSessionPage();

	const request = await RequestServe.fetchByIDWithAll(params.id);
	// The same answer for "does not exist" and "not yours", so order numbers cannot be probed.
	if (request == undefined) redirect("/not-found");
	const isStaff = session.permission !== AccountPermission.User;
	if (request.requesterEmail !== session.email && !isStaff) redirect("/not-found");

	return <>

		<HorizontalWrap className="py-8">
			<RequestDetails request={request} />
		</HorizontalWrap>

	</>;
}
