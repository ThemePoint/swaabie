import { net } from 'electron';
import { runTool } from './cloudTools';

/** Google's APIs with the sign-in of gcloud. The token stays in memory and is never stored. */

const TOKEN_MS = 5 * 60_000;
let cached: { token: Promise<string>; at: number } | null = null;

function googleToken(): Promise<string> {
	if (cached && Date.now() - cached.at < TOKEN_MS) return cached.token;
	const token = runTool('gcloud', ['auth', 'print-access-token', '--quiet']).then(
		out => out.trim(),
		err => {
			throw new Error(`gcloud is not signed in. Run "gcloud auth login" in a terminal and try again. (${err instanceof Error ? err.message : String(err)})`);
		},
	);
	const entry = { token, at: Date.now() };
	cached = entry;
	token.catch(() => cached === entry && (cached = null));
	return token;
}
/** Asks gcloud again next time, e.g. because someone else may have signed in since. */
export const forgetGoogleToken = (): void => void (cached = null);

export class GoogleError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly reasons: string[],
	) {
		super(message);
	}
}

/** `quotaProject`: counts the request against this project instead of the one all users of gcloud share. */
export async function googleGet<T>(url: string, quotaProject?: string): Promise<T> {
	const ask = async (project?: string): Promise<T> => {
		const response = await net.fetch(url, { headers: { authorization: `Bearer ${await googleToken()}`, ...(project ? { 'x-goog-user-project': project } : {}) }, signal: AbortSignal.timeout(30_000) });
		if (response.ok) return (await response.json()) as T;
		const body = (await response.json().catch(() => null)) as { error?: { message?: string; details?: { reason?: string }[] } } | null;
		const reasons = (body?.error?.details ?? []).flatMap(d => d.reason ?? []);
		throw new GoogleError(body?.error?.message?.split('\n')[0].slice(0, 300) ?? `Google Cloud answered ${response.status}`, response.status, reasons);
	};
	try {
		return await ask(quotaProject);
	} catch (err) {
		if (!(err instanceof GoogleError)) throw err;
		// The token ran out before its time here.
		if (err.status === 401) {
			forgetGoogleToken();
			return ask(quotaProject);
		}
		// Reading a project does not always include the right to use its quota.
		if (quotaProject && err.reasons.includes('USER_PROJECT_DENIED')) return ask();
		throw err;
	}
}
