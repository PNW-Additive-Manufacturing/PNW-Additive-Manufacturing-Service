import "server-only";
import { z } from "zod";

function errorMissingEnvironmentVariable(variableName: string) {
	throw new Error(`Missing environment variable: ${variableName}`);
}

function getProcessEnvironmentVariable(variableName: string): string {
	const variable = process.env[variableName];
	if (variable == undefined) errorMissingEnvironmentVariable(variableName);
	return variable!;
}

function positiveIntegerFromEnvironment(variableName: string, defaultValue: number): number {
	const text = process.env[variableName];
	if (text == null) return defaultValue;
	const value = Number.parseInt(text);
	return Number.isInteger(value) && value > 0 ? value : defaultValue;
}

const environmentSchema = z.literal("development").or(z.literal("production"));

export default function getConfig() {
	const hostURL = process.env["COOLIFY_FQDN"] ?? "http://localhost:3000";
	const farmAPIUrl = getProcessEnvironmentVariable("FARM_API_URL");
	const uploadDir = getProcessEnvironmentVariable("UPLOAD_DIR");
	const uploadModelDir = `${uploadDir}/models`;
	const uploadProjectShowcaseImageDir = `${uploadDir}/project-showcase-images`;
	const uploadProjectShowcaseAttachmentsDir = `${uploadDir}/project-showcase-attachments`;
	const dbConnectionString = getProcessEnvironmentVariable("DB_CONNECTION");
	const jwtSecret = getProcessEnvironmentVariable("JWT_SECRET");
	const parsedEnvironment = environmentSchema.safeParse(
		getProcessEnvironmentVariable("NODE_ENV")
	);
	if (!parsedEnvironment.success)
		throw new Error(
			"Invalid environment variable: NODE_ENV must either be development or production!"
		);

	const emailUser = getProcessEnvironmentVariable("EMAIL_USER");
	const emailPassword = getProcessEnvironmentVariable("EMAIL_USER_PASSWORD");
	const emailHost = getProcessEnvironmentVariable("EMAIL_HOST");

	// The amount of time in minutes until a password reset requests should expire!
	const accountPasswordResetExpiration = process.env["ACCOUNT_PASSWORD_RESET_EXPIRATION"] == null ? 30 : Number.parseInt(process.env["ACCOUNT_PASSWORD_RESET_EXPIRATION"]);

	// The amount of time in minutes until an email verification code should expire!
	const emailVerificationExpirationMinutes = positiveIntegerFromEnvironment("EMAIL_VERIFICATION_EXPIRATION_MINUTES", 60);

	// How many reverse proxies in front of the app add their own entry to X-Forwarded-For.
	// 1 for Coolify/Traefik. 0 means no trusted proxy: the header is ignored.
	const trustedProxyHopsText = process.env["TRUSTED_PROXY_HOPS"];
	const trustedProxyHopsParsed = trustedProxyHopsText == null ? 1 : Number.parseInt(trustedProxyHopsText);
	const trustedProxyHops = Number.isInteger(trustedProxyHopsParsed) && trustedProxyHopsParsed >= 0 ? trustedProxyHopsParsed : 1;

	// Failed sign ins allowed per client address in 15 minutes.
	const loginIpMaxFailures = positiveIntegerFromEnvironment("LOGIN_IP_MAX_FAILURES", 30);

	// Sign up requests, and password reset requests, allowed per client address in an hour.
	const mailRequestsPerIpPerHour = positiveIntegerFromEnvironment("MAIL_REQUESTS_PER_IP_PER_HOUR", 10);

	// Session cookie secure flag - true in production, false in development
	const sessionCookieSecure = parsedEnvironment.data === "production";

	return {
		sessionCookie: "session-token",
		dbConnectionString,
		jwtSecret,
		hostURL,
		joinHostURL(path: string): URL {
			return new URL(path, this.hostURL);
		},
		uploadModelDir,
		uploadProjectShowcaseImageDir,
		uploadProjectShowcaseAttachmentsDir,
		farmAPIUrl,
		environment: parsedEnvironment.data,
		email: {
			user: emailUser,
			password: emailPassword,
			host: emailHost
		},
		accountPasswordResetExpiration,
		emailVerificationExpirationMinutes,
		trustedProxyHops,
		loginIpMaxFailures,
		mailRequestsPerIpPerHour,
		sessionCookieSecure
	};
}
