import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commandInvocation, isWindows } from '../platform';

/** Running the cloud providers' own command line tools, with the sign-in they already have. */

const TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/** The program's full path, or null when it is not installed (PATH has the usual install places, see toolPath). */
export function findTool(name: string): string | null {
	const names = isWindows ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
	for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
		for (const file of names) {
			const full = path.join(dir, file);
			try {
				fs.accessSync(full, fs.constants.X_OK);
				if (fs.statSync(full).isFile()) return full;
			} catch {
				// Not here.
			}
		}
	}
	return null;
}

/** What a tool says went wrong: its last lines, without Python's or the CLI's own decoration. */
function reason(stderr: string): string {
	const lines = stderr
		.split(/\r?\n/)
		.map(l => l.trim())
		.filter(l => l && !/^(WARNING|Traceback|File ")/i.test(l));
	return lines.slice(-4).join(' ').slice(0, 400);
}

/** Runs a tool and returns what it printed. Nothing of it is logged: some answers hold credentials. */
export function runTool(name: string, args: string[], env: Record<string, string> = {}): Promise<string> {
	const tool = findTool(name);
	if (!tool) return Promise.reject(new Error(`${name} is not installed`));
	const call = commandInvocation(tool, args);
	return new Promise((resolve, reject) => {
		const child = execFile(call.file, call.args, { env: { ...process.env, ...env }, timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, windowsVerbatimArguments: call.windowsVerbatimArguments }, (err, stdout, stderr) => {
			if (!err) resolve(stdout);
			else if (err.killed) reject(new Error(`${name} did not answer in time`));
			else reject(new Error(reason(stderr) || `${name} failed`));
		});
		// No terminal is there to answer a question, so it must not wait for one.
		child.stdin?.end();
	});
}

export async function runJson<T>(name: string, args: string[], env?: Record<string, string>): Promise<T> {
	const out = await runTool(name, args, env);
	try {
		return JSON.parse(out) as T;
	} catch {
		throw new Error(`${name} gave an unexpected answer`);
	}
}

/** Runs `work` for every item, `limit` at a time; the results keep the order of the items. */
export async function pooled<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
	const results: PromiseSettledResult<R>[] = new Array(items.length);
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < items.length) {
			const i = next++;
			try {
				results[i] = { status: 'fulfilled', value: await work(items[i]) };
			} catch (reason) {
				results[i] = { status: 'rejected', reason };
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}
