import fs from 'node:fs/promises';
import path from 'node:path';
import { localName } from '../../shared/files';

/**
 * Unpacks a tar stream from a container into a folder made for it. The container decides what the archive
 * says, so only plain files and folders are created, never links, and each name is checked piece by piece:
 * without links inside, a path made of harmless pieces cannot leave the folder.
 */

const BLOCK = 512;
/** Long names and attributes are read into memory, so they have an end. */
const MAX_META = 1024 * 1024;

interface Header {
	name: string;
	size: number;
	type: string;
	link: string;
}

const text = (b: Buffer, at: number, length: number): string => {
	const part = b.subarray(at, at + length);
	const end = part.indexOf(0);
	return part.subarray(0, end < 0 ? length : end).toString('utf8');
};
function number(b: Buffer, at: number, length: number): number {
	// Sizes above 8 GB are written in binary, marked by the first bit.
	if (b[at] & 0x80) {
		let value = b[at] & 0x7f;
		for (let i = 1; i < length; i++) value = value * 256 + b[at + i];
		return value;
	}
	const digits = text(b, at, length).trim();
	return digits ? parseInt(digits, 8) : 0;
}

function parse(block: Buffer): Header {
	let sum = 0;
	for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : block[i];
	const size = number(block, 124, 12);
	if (number(block, 148, 8) !== sum || !Number.isSafeInteger(size) || size < 0) throw new Error('The archive is damaged');
	const prefix = text(block, 257, 6) === 'ustar' && block[263] === 0x30 ? text(block, 345, 155) : '';
	const name = text(block, 0, 100);
	return { name: prefix ? `${prefix}/${name}` : name, size, type: String.fromCharCode(block[156] || 0x30), link: text(block, 157, 100) };
}

/** `<length> key=value\n`, the length counting itself. */
function pax(data: Buffer): Record<string, string> {
	const found: Record<string, string> = {};
	for (let at = 0; at < data.length;) {
		const space = data.indexOf(32, at);
		const length = space < 0 ? NaN : Number(data.subarray(at, space).toString('latin1'));
		if (!Number.isInteger(length) || length <= space - at || at + length > data.length) break;
		const record = data.subarray(space + 1, at + length - 1).toString('utf8');
		const eq = record.indexOf('=');
		if (eq > 0) found[record.slice(0, eq)] = record.slice(eq + 1);
		at += length;
	}
	return found;
}

/** The pieces of an entry's path below the folder; null when it must not be unpacked. */
export function safePath(name: string, strip: string, windows: boolean): string[] | null {
	if (name.startsWith('/')) return null;
	const parts = name.split('/').filter(p => p && p !== '.');
	if (parts[0] === strip) parts.shift();
	const safe = parts.map(p => localName(p, windows));
	return safe.some(p => p === null) ? null : (safe as string[]);
}

export class TarExtractor {
	files: number = 0;
	skipped: number = 0;
	/** The archive came to its proper end. */
	ended: boolean = false;
	private head: Buffer = Buffer.alloc(0);
	private left: number = 0;
	private padding: number = 0;
	private file: fs.FileHandle | null = null;
	private meta: { type: string; parts: Buffer[] } | null = null;
	private next: Partial<Header> = {};
	/** Where the files of the archive went, for links to the same file. */
	private readonly made: Map<string, string> = new Map();

	/** `root` must be a new, empty folder; `strip` is the folder that was packed. */
	constructor(
		private readonly root: string,
		private readonly strip: string,
		private readonly windows: boolean = process.platform === 'win32',
	) {}

	async write(chunk: Buffer): Promise<void> {
		let at = 0;
		while (at < chunk.length && !this.ended) {
			if (this.left) {
				const part = chunk.subarray(at, at + this.left);
				if (this.meta) this.meta.parts.push(part);
				else if (this.file) await writeAll(this.file, part);
				this.left -= part.length;
				at += part.length;
				if (!this.left) await this.close();
			} else if (this.padding) {
				const skip = Math.min(this.padding, chunk.length - at);
				this.padding -= skip;
				at += skip;
			} else {
				const part = chunk.subarray(at, at + BLOCK - this.head.length);
				this.head = Buffer.concat([this.head, part]);
				at += part.length;
				if (this.head.length < BLOCK) return;
				const block = this.head;
				this.head = Buffer.alloc(0);
				if (block.every(x => x === 0)) this.ended = true;
				else await this.begin(parse(block));
			}
		}
	}

	/** Closes what is open; the archive may have broken off. */
	async finish(): Promise<void> {
		await this.file?.close();
		this.file = null;
	}

	private async begin(header: Header): Promise<void> {
		this.left = header.size;
		this.padding = (BLOCK - (header.size % BLOCK)) % BLOCK;
		if ('LKxg'.includes(header.type)) {
			if (header.size > MAX_META) throw new Error('The archive is damaged');
			this.meta = { type: header.type, parts: [] };
			if (!header.size) await this.close();
			return;
		}
		const entry = { ...header, ...this.next };
		this.next = {};
		// A size from the attributes replaces the one in the header.
		this.left = entry.size;
		this.padding = (BLOCK - (entry.size % BLOCK)) % BLOCK;
		const parts = safePath(entry.name, this.strip, this.windows);
		if (!parts) this.skipped++;
		else if (entry.type === '5') await this.orSkip(() => fs.mkdir(path.join(this.root, ...parts), { recursive: true }));
		else if (entry.type === '0' || entry.type === '7') await this.open(entry.name, parts);
		else if (entry.type === '1') await this.copy(entry, parts);
		else this.skipped++;
		if (!this.left) await this.close();
	}

	private async open(name: string, parts: string[]): Promise<void> {
		if (!parts.length) return void this.skipped++;
		const target = path.join(this.root, ...parts);
		await this.orSkip(async () => {
			await fs.mkdir(path.dirname(target), { recursive: true });
			// Never over something that is there, such as a name that only differs in case.
			this.file = await fs.open(target, 'wx', 0o644);
			this.made.set(name, target);
			this.files++;
		});
	}

	/** A second name of a file already unpacked becomes a copy. */
	private async copy(entry: Header, parts: string[]): Promise<void> {
		const source = this.made.get(entry.link);
		if (!source || !parts.length) return void this.skipped++;
		const target = path.join(this.root, ...parts);
		await this.orSkip(async () => {
			await fs.mkdir(path.dirname(target), { recursive: true });
			await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
			this.made.set(entry.name, target);
			this.files++;
		});
	}

	/** Names this computer cannot store are left out; a full disk is an error. */
	private async orSkip(run: () => Promise<unknown>): Promise<void> {
		try {
			await run();
		} catch (err) {
			if (!['EEXIST', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG', 'EINVAL', 'EILSEQ', 'ENOENT'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
			this.skipped++;
		}
	}

	private async close(): Promise<void> {
		if (this.meta) {
			const data = Buffer.concat(this.meta.parts);
			const { type } = this.meta;
			this.meta = null;
			if (type === 'L') this.next.name = text(data, 0, data.length);
			else if (type === 'K') this.next.link = text(data, 0, data.length);
			else if (type === 'x') {
				const { path: name, linkpath, size } = pax(data);
				if (name !== undefined) this.next.name = name;
				if (linkpath !== undefined) this.next.link = linkpath;
				if (size !== undefined) {
					const bytes = Number(size);
					if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('The archive is damaged');
					this.next.size = bytes;
				}
			}
		}
		await this.file?.close();
		this.file = null;
	}
}

async function writeAll(file: fs.FileHandle, data: Buffer): Promise<void> {
	for (let at = 0; at < data.length;) at += (await file.write(data, at)).bytesWritten;
}
