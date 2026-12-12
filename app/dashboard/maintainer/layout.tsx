import HorizontalWrap from '@/app/components/HorizontalWrap';
import { requireStaffPage } from '@/app/api/util/PageGuards';
import checkDiskSpace from 'check-disk-space';

export default async function MaintainerLayout({ children }: { children: React.ReactNode; }) {
	// Every page below also checks for itself: a layout alone is not a guard. This one only keeps
	// the storage figures below from being rendered for visitors who are not staff.
	await requireStaffPage();

	// Popup any site-critical issues on every page of the maintainer dashboard.
	// This could include low-storage, or domain expiration status? We shall see.

	// The amount of space free and in total in GBs!
	// TODO: Change to a multiple.
	const remainingStorage = Math.round((await checkDiskSpace(process.cwd())).free / 1000000000);
	const isLowOnStorage = remainingStorage < 50;

	return <>
		<HorizontalWrap>
			{isLowOnStorage &&
			<div className="mt-4 mb-0 rounded-md border-dashed border-2 border-red-500 w-full h-full bg-red-100 p-3 text-sm">
				{isLowOnStorage && <p>Available storage is under 50 GB ({remainingStorage} GB remaining). Attempt to purge stale models or expand volume.</p>}
			</div>}
		</HorizontalWrap>
		{children}
	</>;
}
