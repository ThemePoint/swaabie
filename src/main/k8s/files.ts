import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { Exec, type V1Status } from '@kubernetes/client-node';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { FILES, localName, PREVIEW_BYTES, type DownloadResult, type FileFailure, type FileList, type FilePlace, type FileProgress, type FileText, type PickedFiles, type UploadResult } from '../../shared/files';
import { connectionLog } from '../logger';
import { asText, EXISTS_CODE, existingCommand, listCommand, parseLs, parseStat, plainListCommand, reasonOfCode, reasonOfText, uploadCommand } from './fileList';
import { explain } from './http';
import { sessionOf, told, writableSession, type KubeSession } from './sessions';
import { TarExtractor } from './tar';

/** Files in a container, read and written by the programs that are in it, as `kubectl cp` does. */

const MAX_LIST_BYTES = 2 * 1024 * 1024;
const MAX_STDERR = 4096;
const ANSWER_MS = 30_000;
/** Waiting to be written here; beyond that the container has to wait. */
const HIGH_WATER = 4 * 1024 * 1024;
const PROGRESS_MS = 150;
const CHUNK = 64 * 1024;

/** The `ws` socket behind the client's type. */
interface Socket {
	send(data: Buffer, done: (err?: Error) => void): void;
	pause(): void;
	resume(): void;
	terminate(): void;
	onclose: (() => void) | null;
}
interface Ended {
	/** Null: it never started, or nobody knows. */
	code: number | null;
	message: string;
}
interface RunOptions {
	onData?: (chunk: Buffer) => Promise<void> | void;
	input?: { path: string; size: number; onSent: (bytes: number) => void };
	signal?: AbortSignal;
}
class Cancelled extends Error {}

/** Runs one program in the container; each argument arrives as it is, no shell looks at it. */
async function run(session: KubeSession, place: FilePlace, command: string[], options: RunOptions = {}): Promise<Ended> {
	const abort = new AbortController();
	const stop = (): void => abort.abort();
	options.signal?.addEventListener('abort', stop, { once: true });
	if (options.signal?.aborted) stop();
	session.closers.add(stop);
	let stderr = '';
	let status: V1Status | null = null;
	let socket: Socket | null = null;
	try {
		return await new Promise<Ended>((resolve, reject) => {
			const output = new Writable({
				highWaterMark: HIGH_WATER,
				write(chunk: Buffer, _encoding: BufferEncoding, done: (err?: Error) => void): void {
					if (output.writableLength > HIGH_WATER) socket?.pause();
					Promise.resolve(options.onData?.(chunk)).then(() => done(), done);
				},
			});
			output.on('drain', () => socket?.resume());
			output.on('error', reject);
			const errors = new Writable({
				write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
					if (stderr.length < MAX_STDERR) stderr += chunk.toString('utf8');
					done();
				},
			});
			// The client ends both streams with the status; what was written before is through by then.
			output.on('finish', () => {
				const code = status?.status === 'Success' ? 0 : Number(status?.details?.causes?.find(c => c.reason === 'ExitCode')?.message ?? NaN);
				resolve({ code: Number.isNaN(code) ? null : code, message: (stderr.trim() || status?.message || '').slice(0, 500) });
			});
			const cancelled = (): void => {
				socket?.terminate();
				reject(new Cancelled('Cancelled'));
			};
			abort.signal.addEventListener('abort', cancelled, { once: true });
			if (abort.signal.aborted) return cancelled();
			new Exec(session.config)
				// The input only says that there is one; it is sent below, at the pace of the connection.
				.exec(encodeURIComponent(place.namespace), encodeURIComponent(place.pod), place.container, command, output, errors, options.input ? new PassThrough() : null, false, s => (status = s))
				.then(async ws => {
					socket = ws as unknown as Socket;
					if (abort.signal.aborted) return socket.terminate();
					socket.onclose = () => void (status || reject(new Error('The connection was closed')));
					if (options.input) await feed(socket, options.input, abort.signal, () => !!status);
				})
				.catch((err: { message?: string; error?: unknown }) => reject((err.error as Error | undefined) ?? new Error(err.message || 'The container could not be reached')));
		});
	} finally {
		session.closers.delete(stop);
		options.signal?.removeEventListener('abort', stop);
		(socket as Socket | null)?.terminate();
	}
}

/** Sends exactly as many bytes as were announced; the program in the container waits for them. */
async function feed(socket: Socket, input: NonNullable<RunOptions['input']>, signal: AbortSignal, over: () => boolean): Promise<void> {
	if (!input.size) return;
	let sent = 0;
	for await (const chunk of createReadStream(input.path, { end: input.size - 1, highWaterMark: CHUNK }) as AsyncIterable<Buffer>) {
		// It gave up, and says itself why.
		if (signal.aborted || over()) return;
		try {
			await new Promise<void>((resolve, reject) => socket.send(Buffer.concat([Buffer.from([0]), chunk]), err => (err ? reject(err) : resolve())));
		} catch (err) {
			if (over()) return;
			throw err;
		}
		sent += chunk.length;
		input.onSent(chunk.length);
	}
	if (sent < input.size) throw new Error('The file changed while it was being sent');
}

const failed = (reason: FileFailure['reason'], message: string = ''): FileFailure => ({ ok: false, reason, message });
const failedBy = ({ code, message }: Ended): FileFailure => {
	// 126 and 127 are the shell's own words for a program that is not there.
	const reason = reasonOfCode(code) ?? (code === 127 || code === 126 ? 'noTools' : reasonOfText(message));
	return failed(reason, message);
};
/** Turns what was thrown into an answer, so the window can say it in its language. */
async function answer<T>(session: KubeSession, work: () => Promise<T>): Promise<T | FileFailure> {
	try {
		return await work();
	} catch (err) {
		if (err instanceof Cancelled) return failed('cancelled');
		const message = explain(err, session.server);
		return failed((err as NodeJS.ErrnoException).code === 'ENOSPC' ? 'full' : reasonOfText(message), message);
	}
}

function checkPath(value: string): string {
	if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0') || value.length > 4096) throw new Error('This is not a path inside the container');
	return value;
}

/** What a program writes, up to a limit, after which it is stopped. */
async function capture(session: KubeSession, place: FilePlace, command: string[], max: number): Promise<Ended & { data: Buffer; cut: boolean }> {
	const parts: Buffer[] = [];
	let size = 0;
	const enough = new AbortController();
	const timer = setTimeout(() => enough.abort(), ANSWER_MS);
	try {
		const ended = await run(session, place, command, {
			signal: enough.signal,
			onData: chunk => {
				if (size < max) parts.push(chunk.subarray(0, max - size));
				size += chunk.length;
				if (size > max) enough.abort();
			},
		});
		return { ...ended, data: Buffer.concat(parts), cut: size > max };
	} catch (err) {
		if (!(err instanceof Cancelled)) throw err;
		if (size > max) return { code: 0, message: '', data: Buffer.concat(parts), cut: true };
		throw new Error('The container did not answer in time', { cause: err });
	} finally {
		clearTimeout(timer);
	}
}

async function list(id: string, place: FilePlace, dir: string): Promise<FileList> {
	const session = sessionOf(id);
	checkPath(dir);
	return answer(session, async (): Promise<FileList> => {
		const found = await capture(session, place, listCommand(dir), MAX_LIST_BYTES);
		const entries = parseStat(found.data.toString('utf8'));
		if (found.code === 0 || entries.length) return { ok: true, entries, truncated: found.cut };
		const failure = failedBy(found);
		// No shell, no stat, or one that does not know the format: ls alone may still do.
		if (failure.reason !== 'noTools' && failure.reason !== 'other') return failure;
		const plain = await capture(session, place, plainListCommand(dir), MAX_LIST_BYTES);
		return plain.code === 0 ? { ok: true, entries: parseLs(plain.data.toString('utf8')), truncated: plain.cut } : failedBy(plain);
	});
}

async function read(id: string, place: FilePlace, file: string): Promise<FileText> {
	const session = sessionOf(id);
	checkPath(file);
	return answer(session, async (): Promise<FileText> => {
		let found = await capture(session, place, ['head', '-c', String(PREVIEW_BYTES + 1), file], PREVIEW_BYTES);
		if (found.code !== 0 && !found.data.length && failedBy(found).reason === 'noTools') found = await capture(session, place, ['cat', file], PREVIEW_BYTES);
		if (found.code !== 0) return failedBy(found);
		return { ok: true, text: asText(found.data, found.cut), truncated: found.cut };
	});
}

// ---- transfers ----

type Report = (bytes: number) => void;
const transfers = new Map<string, AbortController>();

async function downloadFile(session: KubeSession, place: FilePlace, source: string, target: string, signal: AbortSignal, report: Report): Promise<DownloadResult> {
	const part = `${target}.${randomUUID().slice(0, 8)}.part`;
	try {
		for (const command of [
			['cat', source],
			['dd', `if=${source}`, 'bs=65536'],
		]) {
			const file = await fs.open(part, 'w');
			let size = 0;
			const ended = await run(session, place, command, {
				signal,
				onData: async chunk => {
					for (let at = 0; at < chunk.length;) at += (await file.write(chunk, at)).bytesWritten;
					size += chunk.length;
					report(chunk.length);
				},
			}).finally(() => file.close());
			if (ended.code === 0) {
				await fs.rename(part, target);
				return { ok: true, path: target, files: 1, skipped: 0, note: '' };
			}
			const failure = failedBy(ended);
			if (failure.reason !== 'noTools' || size) return failure;
		}
		return failed('noTools');
	} finally {
		await fs.rm(part, { force: true });
	}
}

async function downloadFolder(session: KubeSession, place: FilePlace, source: string, into: string, signal: AbortSignal, report: Report): Promise<DownloadResult> {
	const name = path.posix.basename(source);
	// A new folder of its own, so nothing that is already there can be touched.
	const wanted = path.join(into, localName(name, process.platform === 'win32') ?? place.pod);
	let root = wanted;
	for (let n = 2; ; n++) {
		try {
			await fs.mkdir(root);
			break;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n > 1000) throw err;
			root = `${wanted} (${n})`;
		}
	}
	const tar = new TarExtractor(root, name);
	let kept = false;
	try {
		// `./` keeps a name that starts with a dash from being read as an option.
		const ended = await run(session, place, ['tar', 'cf', '-', '-C', path.posix.dirname(source), name ? `./${name}` : '.'], {
			signal,
			onData: async chunk => {
				await tar.write(chunk);
				report(chunk.length);
			},
		});
		if (!tar.ended) return ended.code === 0 ? failed('other', 'The archive broke off') : failedBy(ended);
		kept = true;
		// tar also complains about single files it may not read; the rest is there.
		return { ok: true, path: root, files: tar.files, skipped: tar.skipped, note: ended.code === 0 ? '' : ended.message };
	} finally {
		await tar.finish();
		if (!kept) await fs.rm(root, { recursive: true, force: true });
	}
}

/** Paths stay here; newest last. */
const picked = new Map<string, string[]>();
const MAX_PICKED = 20;
async function pick(paths: string[]): Promise<PickedFiles> {
	const found = await Promise.all(paths.filter(Boolean).map(async p => ({ path: p, stat: await fs.stat(p) })));
	const files = found.filter(f => f.stat.isFile());
	const token = randomUUID();
	picked.set(
		token,
		files.map(f => f.path),
	);
	for (const old of [...picked.keys()].slice(0, -MAX_PICKED)) picked.delete(old);
	return { token, files: files.map(f => ({ name: path.basename(f.path), size: f.stat.size })), folders: found.filter(f => f.stat.isDirectory()).length };
}

async function upload(id: string, place: FilePlace, dir: string, token: string, replace: boolean, signal: AbortSignal, begin: (total: number) => Report): Promise<UploadResult> {
	const session = writableSession(id);
	checkPath(dir);
	const paths = picked.get(token);
	if (!paths?.length) throw new Error('Choose the files again');
	return answer(session, async (): Promise<UploadResult> => {
		const names = paths.map(p => path.basename(p));
		const taken = await capture(session, place, existingCommand(dir, names), MAX_LIST_BYTES);
		if (taken.code !== 0) return failedBy(taken);
		const existing = taken.data.toString('utf8').split('/').filter(Boolean);
		if (existing.length && !replace) return { ok: false, reason: 'exists', names: existing };
		const sizes = await Promise.all(paths.map(async p => (await fs.stat(p)).size));
		const report = begin(sizes.reduce((a, b) => a + b, 0));
		for (const [i, file] of paths.entries()) {
			const target = `${dir.replace(/\/+$/, '')}/${names[i]}`;
			const ended = await run(session, place, uploadCommand(sizes[i], target, replace, randomUUID().slice(0, 8)), { signal, input: { path: file, size: sizes[i], onSent: report } });
			if (ended.code === EXISTS_CODE) return { ok: false, reason: 'exists', names: [names[i]] };
			if (ended.code !== 0) return failedBy(ended);
		}
		picked.delete(token);
		connectionLog(id).info(`Copied ${paths.length} files into ${place.namespace}/${place.pod}`);
		return { ok: true, files: paths.length };
	});
}

/** `own` ends a transfer when its window reloads or closes. */
export function registerFilesIpc(own: (contents: WebContents, close: () => void) => void): void {
	/** A transfer under the id the window gave it, with its progress. */
	async function transfer<T>(e: IpcMainInvokeEvent, transferId: string, work: (signal: AbortSignal, begin: (total: number | null) => Report) => Promise<T>): Promise<T> {
		const abort = new AbortController();
		transfers.set(transferId, abort);
		own(e.sender, () => abort.abort());
		let last = 0;
		const begin = (total: number | null): Report => {
			let done = 0;
			return bytes => {
				done += bytes;
				if (Date.now() - last < PROGRESS_MS && done !== total) return;
				last = Date.now();
				if (!e.sender.isDestroyed()) e.sender.send(FILES.PROGRESS, { id: transferId, done, total } satisfies FileProgress);
			};
		};
		try {
			return await work(abort.signal, begin);
		} finally {
			transfers.delete(transferId);
		}
	}
	const windowOf = (e: IpcMainInvokeEvent): BrowserWindow => BrowserWindow.fromWebContents(e.sender)!;

	ipcMain.handle(FILES.LIST, (_e, id: string, place: FilePlace, dir: string) => told(id, () => list(id, place, dir)));
	ipcMain.handle(FILES.READ, (_e, id: string, place: FilePlace, file: string) => told(id, () => read(id, place, file)));
	ipcMain.handle(FILES.DOWNLOAD, (e, id: string, transferId: string, place: FilePlace, source: string, folder: boolean, size: number | null) =>
		told(id, async (): Promise<DownloadResult> => {
			const session = sessionOf(id);
			checkPath(source);
			const none: DownloadResult = { ok: true, path: null, files: 0, skipped: 0, note: '' };
			const name = localName(path.posix.basename(source), process.platform === 'win32') ?? place.pod;
			if (folder) {
				const { filePaths } = await dialog.showOpenDialog(windowOf(e), { properties: ['openDirectory', 'createDirectory'] });
				if (!filePaths[0]) return none;
				return transfer(e, transferId, (signal, begin) => answer(session, () => downloadFolder(session, place, source, filePaths[0], signal, begin(null))));
			}
			const { filePath } = await dialog.showSaveDialog(windowOf(e), { defaultPath: name });
			if (!filePath) return none;
			return transfer(e, transferId, (signal, begin) => answer(session, () => downloadFile(session, place, source, filePath, signal, begin(size))));
		}),
	);
	ipcMain.handle(FILES.PICK, async (e): Promise<PickedFiles> => pick((await dialog.showOpenDialog(windowOf(e), { properties: ['openFile', 'multiSelections'] })).filePaths));
	ipcMain.handle(FILES.DROP, (_e, paths: string[]) => pick(paths));
	ipcMain.handle(FILES.UPLOAD, (e, id: string, transferId: string, place: FilePlace, dir: string, token: string, replace: boolean) =>
		told(id, () => transfer(e, transferId, (signal, begin) => upload(id, place, dir, token, replace, signal, begin))),
	);
	ipcMain.handle(FILES.CANCEL, (_e, transferId: string) => transfers.get(transferId)?.abort());
}
