/** Files inside a container. Names and contents come from there and are not to be trusted. */
export const FILES = {
	LIST: 'files:list',
	READ: 'files:read',
	DOWNLOAD: 'files:download',
	PICK: 'files:pick',
	DROP: 'files:drop',
	UPLOAD: 'files:upload',
	CANCEL: 'files:cancel',
	VOLUME: 'files:volume',
	HELPER_OPEN: 'files:helperOpen',
	HELPER_CLOSE: 'files:helperClose',
	/** main → window: FileProgress */
	PROGRESS: 'files:progress',
} as const;

/** More is read in an editor, not in a preview. */
export const PREVIEW_BYTES = 512 * 1024;

export interface FilePlace {
	namespace: string;
	pod: string;
	container: string;
}
/** A container that has a volume claim mounted. */
export interface VolumePlace {
	pod: string;
	container: string;
	/** The folder it is mounted at. */
	root: string;
	/** Only this folder of the volume is mounted there. */
	part: string | null;
	readOnly: boolean;
}
export interface VolumeReport {
	places: VolumePlace[];
	/** Whether a helper pod could mount it, or why not. */
	helper: 'ok' | 'block' | 'unbound' | 'readOnlyCluster' | 'exclusive';
}
export const HELPER_CONTAINER = 'files';
export const HELPER_ROOT = '/volume';
export const HELPER_IMAGE = 'busybox:1.37';
export type HelperResult = { ok: true; pod: string } | { ok: false; reason: 'cancelled' | 'image' | 'refused' | 'unschedulable' | 'timeout' | 'failed'; message: string };
export interface FileEntry {
	name: string;
	/** `other`: devices, sockets and pipes. */
	kind: 'dir' | 'file' | 'link' | 'other';
	size: number;
	/** `rwxr-xr-x` */
	mode: string;
	changedAt: string | null;
}
export const FILE_FAILURES = ['noTools', 'missing', 'denied', 'notDirectory', 'isDirectory', 'notRunning', 'forbidden', 'full', 'readOnlyDisk', 'changed', 'cancelled', 'other'] as const;
export type FileFailureReason = (typeof FILE_FAILURES)[number];
export interface FileFailure {
	ok: false;
	reason: FileFailureReason;
	/** What the container or the system said, where there is more to say. */
	message: string;
}
export type FileList = { ok: true; entries: FileEntry[]; truncated: boolean } | FileFailure;
export type FileText = { ok: true; /** Null: not text. */ text: string | null; truncated: boolean } | FileFailure;
/** `path` null: no place was chosen. `skipped`: links, devices and names this computer cannot store. */
export type DownloadResult = { ok: true; path: string | null; files: number; skipped: number; note: string } | FileFailure;
/** Files chosen on this computer; the window only gets a token for them, not their paths. */
export interface PickedFiles {
	token: string;
	files: { name: string; size: number }[];
	/** Folders among them, which are left out. */
	folders: number;
}
export type UploadResult = { ok: true; files: number } | { ok: false; reason: 'exists'; names: string[] } | FileFailure;
export interface FileProgress {
	id: string;
	done: number;
	/** Null: not known, as for a folder. */
	total: number | null;
}

/** A path inside the container, always absolute and without `.` and `..`. */
export function joinPath(dir: string, name: string): string {
	return `${dir.replace(/\/+$/, '')}/${name}`;
}
export const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';
export const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

// Control characters, and those that turn the direction of text around to make a name look like another.
// eslint-disable-next-line no-control-regex
const MISLEADING = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/** A name as it can be shown without pretending to be another one. */
export const shownName = (name: string): string => name.replace(MISLEADING, '\ufffd');

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
/** One name on this computer's disk for one from the container; null when it can only do harm. */
export function localName(name: string, windows: boolean): string | null {
	if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) return null;
	let safe = name.replace(MISLEADING, '_');
	if (windows) {
		safe = safe.replace(/[<>:"|?*\\]/g, '_').replace(/[. ]+$/, '_');
		if (RESERVED.test(safe)) safe = `_${safe}`;
	}
	return safe;
}
