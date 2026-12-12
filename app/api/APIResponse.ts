export function resError<T>(errorMessage: string): APIData<T> {
	return {
		success: false,
		errorMessage: errorMessage
	};
}

export function resUnauthorized<D>(): APIData<D> {
	return {
		success: false,
		errorMessage: "You are not authorized to access this resource!"
	};
}

export function resOkData<D>(data: D): APIData<D> {
	return {
		success: true,
		...data
	};
}

export function resOk(): APIData<{}> {
	return {
		success: true
	};
}

/**
 * An error whose message was written for the user and is safe to show them.
 * Any other error is logged on the server and replaced with a fixed message,
 * because database and library errors name tables, columns and paths.
 */
export class UserFacingError extends Error {}

export async function resAttemptAsync<D extends Record<string, any>>(fun: () => Promise<APIData<D>>): Promise<APIData<D>> {
	try {
		return await fun();
	}
	catch (error) {
		if (error instanceof UserFacingError) {
			return resError(error.message);
		}
		console.error("[action failed]", error);
		return resError("Something went wrong. Please try again.");
	}
}

export type APIData<T> = ({ success: true } & T) | ({ success: false; errorMessage?: string });
