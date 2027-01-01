import type { FileEntry, FileFailureReason } from '../../shared/files';

/** The scripts that run in a container and how their answers are read. The scripts never change: what they work on comes as arguments. */

/** Exit codes of the scripts below. */
const CODES: Record<number, FileFailureReason> = { 42: 'noTools', 43: 'notDirectory', 44: 'missing', 45: 'denied', 47: 'changed', 48: 'isDirectory' };
export const reasonOfCode = (code: number | null): FileFailureReason | undefined => (code === null ? undefined : CODES[code]);

const sh = (script: string, ...args: string[]): string[] => ['sh', '-c', script, 'sh', ...args];

const LIST = `[ -e "$1" ] || exit 44
[ -d "$1" ] || exit 43
cd -- "$1" 2>/dev/null && [ -r . ] || exit 45
command -v find >/dev/null 2>&1 && command -v stat >/dev/null 2>&1 || exit 42
exec find . ! -name . -prune -exec stat -c '%f %s %Y %n' {} +`;
export const listCommand = (path: string): string[] => sh(LIST, path);
/** Without a shell, and with a slash so a link to a folder shows the folder. */
export const plainListCommand = (path: string): string[] => ['ls', '-lAn', '--', `${path.replace(/\/+$/, '')}/`];

const EXISTING = `[ -d "$1" ] || exit 43
cd -- "$1" 2>/dev/null && [ -w . ] || exit 45
shift
for f in "$@"; do if [ -e "./$f" ] || [ -L "./$f" ]; then printf '%s/' "$f"; fi; done`;
/** Which of the names are taken, each followed by a slash, which no name can contain. */
export const existingCommand = (dir: string, names: string[]): string[] => sh(EXISTING, dir, ...names);

// First next to its place, so a broken transfer leaves the old file alone. An existing one is written into, to keep its owner and rights.
const UPLOAD = `command -v head >/dev/null 2>&1 && command -v wc >/dev/null 2>&1 || exit 42
[ -d "$2" ] && exit 48
if [ "$3" != replace ]; then if [ -e "$2" ] || [ -L "$2" ]; then exit 46; fi; fi
part="$2.swaabie-$4"
trap 'rm -f -- "$part"' EXIT
trap 'exit 1' HUP INT TERM
if [ "$1" -eq 0 ]; then : > "$part"; else head -c "$1" > "$part"; fi || exit 49
[ "$(wc -c < "$part")" -eq "$1" ] || exit 47
if [ -e "$2" ]; then cat -- "$part" > "$2" || exit 49; else mv -- "$part" "$2" || exit 49; fi`;
export const uploadCommand = (size: number, path: string, replace: boolean, token: string): string[] => sh(UPLOAD, String(size), path, replace ? 'replace' : 'new', token);
export const EXISTS_CODE = 46;

const KINDS: Record<number, FileEntry['kind']> = { 0o040000: 'dir', 0o100000: 'file', 0o120000: 'link' };
const bits = (mode: number): string => [...'rwxrwxrwx'].map((c, i) => (mode & (1 << (8 - i)) ? c : '-')).join('');

/**
 * Lines of `<mode> <size> <time> ./<name>`. A name may contain line breaks, but never a slash, so each
 * slash starts exactly one name, and what follows its last line break is the next entry's start.
 */
export function parseStat(output: string): FileEntry[] {
	const parts = output.split('/');
	const entries: FileEntry[] = [];
	let head = parts[0];
	for (const part of parts.slice(1)) {
		const end = part.lastIndexOf('\n');
		const m = /^([0-9a-f]+) (\d+) (-?\d+) \.$/.exec(head);
		// Cut off in the middle of a name.
		if (end < 0) break;
		head = part.slice(end + 1);
		if (!m) continue;
		const mode = parseInt(m[1], 16);
		const time = new Date(Number(m[3]) * 1000);
		entries.push({ name: part.slice(0, end), kind: KINDS[mode & 0o170000] ?? 'other', size: Number(m[2]), mode: bits(mode), changedAt: Number.isNaN(time.getTime()) ? null : time.toISOString() });
	}
	return entries;
}

/** `ls -l`, for images without stat. Its dates leave out the year or the time, so there are none here. */
export function parseLs(output: string): FileEntry[] {
	return output.split('\n').flatMap((line): FileEntry[] => {
		const m = /^([dlbcps-])([rwxsStT-]{9})[.+@]?\s+\d+\s+\d+\s+\d+\s+(\d+)(?:,\s*\d+)?\s+\S+\s+\S+\s+\S+ (.+)$/.exec(line);
		if (!m) return [];
		const kind = m[1] === 'd' ? 'dir' : m[1] === 'l' ? 'link' : m[1] === '-' ? 'file' : 'other';
		return [{ name: kind === 'link' ? m[4].split(' -> ')[0] : m[4], kind, size: kind === 'other' ? 0 : Number(m[3]), mode: m[2], changedAt: null }];
	});
}

/** What a tool's complaint means. */
export function reasonOfText(message: string): FileFailureReason {
	if (/not found in \$PATH|executable file .*not found|exec: .*(no such file or directory|not found)|OCI runtime exec failed.*no such file/is.test(message)) return 'noTools';
	if (/container not found|not running|stopped container|is not created|container .* (has terminated|is waiting)/i.test(message)) return 'notRunning';
	if (/no space left|quota exceeded/i.test(message)) return 'full';
	if (/read-only file system/i.test(message)) return 'readOnlyDisk';
	if (/permission denied|operation not permitted/i.test(message)) return 'denied';
	if (/no such file/i.test(message)) return 'missing';
	if (/is a directory/i.test(message)) return 'isDirectory';
	if (/server response: 40[13]|forbidden/i.test(message)) return 'forbidden';
	return 'other';
}

/** The text of a file, or null when it is none. Cut off, it may end inside a character. */
export function asText(data: Buffer, cut: boolean): string | null {
	if (data.includes(0)) return null;
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(data, { stream: cut });
	} catch {
		return null;
	}
}
