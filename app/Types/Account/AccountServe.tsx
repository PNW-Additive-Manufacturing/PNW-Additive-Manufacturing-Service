import db from "@/app/api/Database";
import * as Crypto from "@/app/api/util/Crypto";
import * as Mail from "@/app/api/util/Mail";
import getConfig from "@/app/getConfig";
import { addMinutes } from "@/app/utils/TimeUtils";
import * as PDF from "ams-pdf";
import MemoryStream from "memorystream";
import postgres from "postgres";
import Account, {
	AccountEmailVerification,
	AccountPermission,
	AccountWithTransactions
} from "./Account";
import { WalletTransaction, WalletTransactionStatus } from "./Wallet";

const appConfig = getConfig();

export default class AccountServe {
	public static async getBalance(accountEmail: string): Promise<number> {
		const summedTransactions =
			((
				await db`SELECT SUM(AmountInCents) FROM WalletTransaction WHERE AccountEmail=${accountEmail} AND Status=${WalletTransactionStatus.Paid}`
			)[0].sum as number) ?? 0;

		const summedRequests =
			((
				await db`SELECT SUM(TotalPriceInCents) FROM Request WHERE OwnerEmail=${accountEmail} AND PaidAt IS NOT NULL`
			)[0].sum as number) ?? 0;

		const accountBalanceInCents = summedTransactions - summedRequests;
		return accountBalanceInCents;
	}

	public static async queryAll(
	): Promise<Account[]> {
		const query = await db`SELECT * FROM Account`;

		return query.map((accountRow) => {
			return {
				email: accountRow.email,
				firstName: accountRow.firstname,
				lastName: accountRow.lastname,
				isEmailVerified: accountRow.isemailverified,
				permission: accountRow.permission as AccountPermission,
				balanceInDollars: 0,
				joinedAt: accountRow.joinedat,
				isTwoStepAuthVerified: accountRow.istwostepauthverified,
				yearOfStudy: accountRow.yearofstudy,
				isBanned: accountRow.isbanned,
				department: accountRow.department
			}
		});
	}

	public static async queryAllWithTransactions(
	): Promise<AccountWithTransactions[]> {
		const query = await db`SELECT * FROM Account ORDER BY JoinedAt ASC`;

		return await Promise.all(query.map(async (accountRow) => {

			const transactions = await AccountServe.queryTransactionsFor(accountRow.email);

			return {
				transactions: transactions,
				email: accountRow.email,
				firstName: accountRow.firstname,
				lastName: accountRow.lastname,
				isEmailVerified: accountRow.isemailverified,
				permission: accountRow.permission as AccountPermission,
				balanceInDollars: (await AccountServe.getBalance(accountRow.email)) / 100,
				joinedAt: accountRow.joinedat,
				isTwoStepAuthVerified: accountRow.istwostepauthverified,
				yearOfStudy: accountRow.yearofstudy,
				isBanned: accountRow.isbanned,
				department: accountRow.department
			} as AccountWithTransactions;
		}));
	}

	public static async queryByEmail(
		email: string
	): Promise<Account | undefined> {
		const query = await db`SELECT * FROM account WHERE email=${email}`;
		if (query.length == 0) return undefined;

		const accountRow = query.at(0)!;
		return {
			email: accountRow.email,
			firstName: accountRow.firstname,
			lastName: accountRow.lastname,
			isEmailVerified: accountRow.isemailverified,
			permission: accountRow.permission as AccountPermission,
			balanceInDollars: (await AccountServe.getBalance(email)) / 100,
			joinedAt: accountRow.joinedat,
			isTwoStepAuthVerified: accountRow.istwostepauthverified,
			yearOfStudy: accountRow.yearofstudy,
			isBanned: accountRow.isbanned,
			department: accountRow.department
		};
	}

	public static async queryMaintainerEmails(): Promise<string[]> {
		return (await db`SELECT Email FROM Account WHERE Permission != 'user'`).map(r => r.email);
	}

	public static async queryEmailVerification(
		token: string
	): Promise<AccountEmailVerification | undefined> {
		const query =
			await db`SELECT * FROM accountverificationcode WHERE code=${token}`;
		if (query.length == 0) return undefined;

		const emailVerificationRow = query.at(0)!;
		return {
			accountEmail: emailVerificationRow.accountemail,
			createdAt: emailVerificationRow.createdat,
			code: emailVerificationRow.code
		};
	}

	/**
	 * Makes a fresh verification code for an account, replacing the old one. Returns null, and
	 * changes nothing, when the current code is younger than the cooldown. That keeps the resend
	 * paths (sign in, sign up again, the resend button) from being used to flood an inbox. It is
	 * one statement, so two requests at the same moment cannot both pass.
	 */
	public static async issueVerificationCode(
		accountEmail: string,
		cooldownInMinutes: number
	): Promise<string | null> {
		const newestAllowedCreation = new Date(Date.now() - cooldownInMinutes * 60000);
		const verificationCode = Crypto.GetRandomString(16);

		const rows = await db`INSERT INTO accountverificationcode (accountemail, code) VALUES (${accountEmail}, ${verificationCode})
			ON CONFLICT (accountemail) DO UPDATE SET code=EXCLUDED.code, createdat=NOW()
			WHERE accountverificationcode.createdat < ${newestAllowedCreation}
			RETURNING code`;

		return rows.length === 0 ? null : (rows[0].code as string);
	}

	public static async sendPasswordReset(accountEmail: string, dbContext?: postgres.Sql<{}>) {
		dbContext = dbContext ?? db;

		// An email with no account fails the foreign key below. The caller answers the same either way.
		const created = await dbContext.begin(async (dbTransaction) => {

			const existingPasswordReset = await dbTransaction`SELECT MAX(CreatedAt) FROM AccountPasswordResetCode WHERE AccountEmail=${accountEmail}`;
			if (existingPasswordReset.at(0)?.max != null) {
				const lastAttempt = existingPasswordReset.at(0)!.max as Date;
				if (new Date() < addMinutes(lastAttempt, 5)) {
					throw new Error("Please wait five minutes to make another password reset request.");
				}

				// Previous password-reset attempt exists. Delete it!
				await dbTransaction`DELETE FROM AccountPasswordResetCode WHERE AccountEmail=${accountEmail}`;
			}

			const createdAt = Date.now();
			const resetCode = Crypto.GetRandomString(16);
			const insertedRow =
				await dbTransaction`INSERT INTO AccountPasswordResetCode (AccountEmail, CreatedAt, Code) VALUES (${accountEmail}, ${createdAt}, ${resetCode})`;

			return {
				resetCode,
				validUntil: new Date(createdAt + appConfig.accountPasswordResetExpiration * 60000)
			}
		});

		// The mail is sent without waiting for the mail server. Waiting would make an email with an
		// account answer slower than one without, which shows which emails have accounts. A failed
		// mail removes the code, so the person can ask again at once.
		Mail.passwordResetTemplate(`${appConfig.hostURL}/user/reset-password/?code=${created.resetCode}`)
			.then((html) => Mail.sendEmail(accountEmail, "Reset your AMS Password", html))
			.catch(async (error) => {
				console.error("[PASSWORD RESET] Failed to send the mail", error);
				try {
					await db`DELETE FROM AccountPasswordResetCode WHERE Code=${created.resetCode}`;
				} catch (cleanupError) {
					console.error("[PASSWORD RESET] Failed to remove the unused code", cleanupError);
				}
			});

		return { validUntil: created.validUntil };
	}

	public static transactionFromSQLQuery(row: postgres.Row): WalletTransaction {
		return {
			id: row!.id,
			accountEmail: row.accountemail,
			amountInCents: Number.parseFloat(row!.amountincents),
			customerPaidInCents: Number.parseFloat(row!.customerpaidincents),
			feesInCents: Number.parseFloat(row!.feesincents),
			paidAt: row!.paidat,
			paymentStatus: row!.status,
			paymentMethod: row!.paymentmethod,
			stripeCheckoutId: row!.stripecheckoutid
		}
	}

	public static async queryPendingTransaction(
		accountEmail: string,
		dbContext?: postgres.Sql<{}>
	): Promise<WalletTransaction | undefined> {
		dbContext = dbContext ?? db;

		const transactionQuery =
			await dbContext`SELECT * FROM WalletTransaction WHERE AccountEmail=${accountEmail} AND Status=${WalletTransactionStatus.Pending}`;
		const transactionRow = transactionQuery.at(0);

		return transactionRow == undefined ? undefined : AccountServe.transactionFromSQLQuery(transactionRow);
	}

	public static async queryTransaction(
		transactionId: string,
		dbContext?: postgres.Sql<{}>
	): Promise<WalletTransaction | undefined> {
		dbContext = dbContext ?? db;

		const transactionQuery =
			await dbContext`SELECT * FROM WalletTransaction WHERE Id=${transactionId}`;
		const transactionRow = transactionQuery.at(0);

		return transactionRow == undefined ? undefined : AccountServe.transactionFromSQLQuery(transactionRow);
	}

	public static async queryTransactionsFor(
		accountEmail: string,
		dbContext?: postgres.Sql<{}>
	): Promise<WalletTransaction[]> {
		dbContext = dbContext ?? db;

		return (
			await dbContext`SELECT  * FROM WalletTransaction WHERE AccountEmail=${accountEmail} ORDER BY PaidAt DESC`
		).map<WalletTransaction>((row) => AccountServe.transactionFromSQLQuery(row));
	}

	public static async deleteTransaction(
		transactionId: string,
		dbContext?: postgres.Sql<{}>
	): Promise<void> {
		dbContext = dbContext ?? db;

		await dbContext`DELETE FROM WalletTransaction WHERE Id=${transactionId}`;
	}

	public static async insertTransaction(
		transaction: Omit<WalletTransaction, "id">,
		dbContext?: postgres.Sql<{}>
	): Promise<string> {
		dbContext = dbContext ?? db;

		const insertQuery = await dbContext`INSERT INTO WalletTransaction ${db({
			accountemail: transaction.accountEmail,
			amountincents: transaction.amountInCents,
			feesincents: transaction.feesInCents,
			paymentmethod: transaction.paymentMethod,
			customerpaidincents: transaction.customerPaidInCents,
			status: transaction.paymentStatus,
			paidat: transaction.paidAt
		})} 
			RETURNING Id`;

		return insertQuery.at(0)!.id as string;
	}

	public static async markTransactionComplete(
		stripeCheckoutId: string,
		dbContext?: postgres.Sql<{}>
	): Promise<boolean> {
		dbContext = dbContext ?? db;

		const updateQuery =
			await dbContext`UPDATE WalletTransaction SET Status=${WalletTransactionStatus.Paid}, PaidAt=NOW() WHERE StripeCheckoutID=${stripeCheckoutId}`;

		return updateQuery.length > 0;
	}
	public static async markTransactionCancelled(
		stripeCheckoutId: string,
		dbContext?: postgres.Sql<{}>
	): Promise<boolean> {
		dbContext = dbContext ?? db;

		const updateQuery =
			await dbContext`UPDATE WalletTransaction SET Status=${WalletTransactionStatus.Cancelled}, PaidAt=NOW() WHERE StripeCheckoutID=${stripeCheckoutId}`;

		return updateQuery.length > 0;
	}
}

export async function makeTransactionPDF(transaction: WalletTransaction, account: Account)
{
    const stream = new MemoryStream();

	await PDF.makeQuotePDF({

		contact: {
			name: `${account.firstName} ${account.lastName}`,
			email: account.email
		},
		feesCostInCents: transaction.feesInCents,
		items: [
			{
				name: "PNW Additive Manufacturing Lab Deposit",
				discountPercent: 0,
				quantity: 1,
				taxInCents: 0,
				unitCostInCents: transaction.amountInCents
			}
		],
		quoteNumber: `W${transaction.id}`,
		payment: transaction.paidAt ? { paidAt: transaction.paidAt, paymentMethod: transaction.paymentMethod.toUpperCase() } : undefined,

	}, stream);

	return stream;
}