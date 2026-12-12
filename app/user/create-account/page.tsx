"use client";

import { Input } from "@/app/components/Input";
import { useFormState, useFormStatus } from "react-dom";
import { tryCreateAccount } from "@/app/api/server-actions/account";
import HorizontalWrap from "@/app/components/HorizontalWrap";
import Image from "next/image";
import { ProgressBar } from "@/app/components/ProgressBar";
import { RiCoupon2Fill } from "react-icons/ri";
import { useEffect, useRef, useState } from "react";
import { Departments, SignupResult, YearsOfStudy } from "@/app/Types/Account/Account";

function SubmitButton() {
	const { pending } = useFormStatus();
	return (
		<input
			className="mb-0 text-left"
			type="submit"
			value={pending ? "Creating Account..." : "Create Account"}
		/>
	);
}

//using this pattern allows us to perform client side validation before sending a request to the
//server to create the account. This can reduce the number of server calls and client
//side validation is much faster than server-side validation.
async function clientSideValidation(prevState: SignupResult, formData: FormData): Promise<SignupResult> {
	let password = formData.get("password");
	let confirmPassword = formData.get("confirm-password");

	if (password !== confirmPassword) {
		return { status: "error", message: "Passwords do not match!" };
	}

	return await tryCreateAccount(prevState, formData);
}

export default function CreateAccount() {
	//note that Server component cannot return null or Class objects, only plain JSONs and primitive types
	let [result, formAction] = useFormState<SignupResult, FormData>(
		clientSideValidation,
		{ status: "idle", message: "" }
	);

	return (
		<HorizontalWrap className="py-8">
			<div className="w-full lg:w-1/3 lg:mx-auto shadow-mdk">
				<Image
					src={"/assets/logo.svg"}
					width={400}
					height={400}
					alt="Logo"
					priority={true}
					className="w-1/4 lg:mx-auto mb-4"></Image>
				<h1 className="text-xl lg:mx-auto font-normal w-fit">
					Sign up for Additive Manufacturing Lab
				</h1>
				<br />
				{result.status === "sent" ? (
					<div className="py-2 w-full">
						<p role="status">{result.message}</p>
						<p className="text-sm mt-2">
							It may take up to 4 minutes for PNW to process the email. The link works for a limited time.
						</p>
					</div>
				) : (
				<div className="py-2 w-full">
					<form action={formAction}>
						<Input
							required={true}
							label="Purdue Northwest Email"
							type="text"
							id="email"
							placeholder="leo@pnw.edu"
						/>
						<div className="lg:flex gap-4">
							<Input
								required={true}
								label="First Name"
								type="text"
								id="firstname"
								placeholder="Leo"
							/>
							<Input
								required={true}
								label="Last Name"
								type="text"
								id="lastname"
								placeholder="Lion"
							/>
						</div>
						<label>Year of Study</label>
						<select title="Year of Study" required id="year-of-study" name="year-of-study" className="w-full block lg:text-sm">
							<option disabled>Select your Year of Study</option>
							{YearsOfStudy.map(y => <option value={y} id={y}>{y}</option>)}
						</select>

						<label>Primary College</label>
						<select title="Department" id="department" name="department" className="w-full block lg:text-sm">
							<option disabled>Select your College</option>
							{Departments.map(d => <option key={d} value={d} id={d}>{d}</option>)}
						</select>

						<Input
							required={true}
							label="Password"
							type="password"
							id="password"
							placeholder="Choose your Password"
						/>
						<p className="text-sm mb-2">
							Password must be at least eight characters long. We
							recommend using a different password than MyPNW.
						</p>
						<Input
							required={true}
							label="Confirm Password"
							type="password"
							id="confirm-password"
							placeholder="Confirm your Password"
						/>

						<SubmitButton />
						<p className="text-sm text-red-500">{result.status === "error" ? result.message : ""}</p>
					</form>
				</div>
				)}

				<a href="/user/login">
					<p className="w-full pb-4 text-sm text-left underline">
						Already have an account? Sign in!
					</p>
				</a>
			</div>
		</HorizontalWrap>
	);
}
