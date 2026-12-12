import { requireStaffPage } from "@/app/api/util/PageGuards";
import QuoteTool from "./QuoteTool";

// The tool itself is a client component and cannot check the session, so this server page does.
export default async function Page() {
	await requireStaffPage();

	return <QuoteTool />;
}
