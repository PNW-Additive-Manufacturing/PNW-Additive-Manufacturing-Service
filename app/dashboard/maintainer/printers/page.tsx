import { requireStaffPage } from "@/app/api/util/PageGuards";
import FilamentServe from "@/app/Types/Filament/FilamentServe";
import Farm from "./farm";
import HorizontalWrap from "@/app/components/HorizontalWrap";

export default async function page() {
	await requireStaffPage();

	const filaments = await FilamentServe.queryAll();

	return <>

		<HorizontalWrap className="py-8">
			<Farm availableFilaments={filaments} />
		</HorizontalWrap>

	</>;
}
