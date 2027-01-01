import { Exec, PortForward, type V1Status } from '@kubernetes/client-node';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { PassThrough, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { K8S, type ForwardRequest, type KubeObject, type LogChunk, type LogLine, type LogOpened, type LogRequest, type ObjectRef, type PortForwardInfo, type ShellEvent, type ShellRequest } from '../../shared/k8s';
import { connectionLog } from '../logger';
import { pooled } from '../clusters/cloudTools';
import { DEBUG_HOURS } from '../../shared/debug';
import { END_DEBUG, startDebug } from './debug';
import { explain } from './http';
import { pathOfRef, podsOf } from './resources';
import { isCurrent, sessionOf, writableSession, type KubeSession } from './sessions';

/** Logs, shells and port forwards: what stays open. Each closes with its session, its tab, or its window. */

type Send = (channel: string, payload: unknown) => void;
/** A day without a single byte: log streams of quiet pods are normal. */
const STREAM_TIMEOUT_MS = 24 * 60 * 60_000;

// ---- logs ----

const MAX_LOG_PODS = 20;
const FLUSH_MS = 80;
/** Lines waiting for the window; a pod writing faster than it can show loses the oldest. */
const MAX_PENDING = 20_000;
const logs = new Map<string, () => void>();

const containersOf = (pod: KubeObject): string[] => [...(pod.spec?.containers ?? []), ...(pod.spec?.initContainers ?? [])].map((c: { name: string }) => c.name);
const ready = (pod: KubeObject): boolean => !pod.metadata.deletionTimestamp && pod.status?.conditions?.some((c: { type: string; status: string }) => c.type === 'Ready' && c.status === 'True');

/** Splits the kubelet's `<time> <text>` lines, across chunk borders. */
function lineReader(onLine: (time: string, text: string) => void): { write: (chunk: Buffer) => void; end: () => void } {
	const decoder = new StringDecoder('utf8');
	let rest = '';
	const emit = (line: string): void => {
		const space = line.indexOf(' ');
		const time = line.slice(0, space);
		if (space > 0 && /^\d{4}-\d\d-\d\dT/.test(time)) onLine(time, line.slice(space + 1));
		else onLine('', line);
	};
	return {
		write: chunk => {
			const parts = (rest + decoder.write(chunk)).split('\n');
			rest = parts.pop() ?? '';
			for (const line of parts) emit(line.replace(/\r$/, ''));
		},
		end: () => {
			if (rest) emit(rest);
			rest = '';
		},
	};
}

/** One of each list in turn, so a limit does not cut off the last ones altogether. Services can share pods: each comes once. */
function takeTurns<T extends { pod: KubeObject }>(lists: T[][]): T[] {
	const seen = new Set<string>();
	const longest = Math.max(0, ...lists.map(l => l.length));
	return Array.from({ length: longest }, (_x, i) => lists.flatMap(l => l.slice(i, i + 1)))
		.flat()
		.filter(({ pod }) => !seen.has(pod.metadata.uid) && seen.add(pod.metadata.uid));
}

export async function openLogs(clusterId: string, request: LogRequest, send: Send): Promise<LogOpened> {
	const session = sessionOf(clusterId);
	const refs: ObjectRef[] = [{ type: request.type, namespace: request.namespace, name: request.name }, ...(request.more ?? [])];
	const found = await pooled(refs, 5, async ref => (await podsOf(session, ref)).sort((a, b) => a.metadata.name.localeCompare(b.metadata.name)));
	const missing = found.flatMap((r, i) => (r.status === 'rejected' ? [{ ref: refs[i], reason: r.reason as unknown }] : []));
	if (missing.length === refs.length) throw missing[0].reason;
	const pods = takeTurns(found.map((r, i) => (r.status === 'fulfilled' ? r.value.map(pod => ({ target: refs[i].name, pod })) : [])));
	const shown = pods.slice(0, MAX_LOG_PODS);
	const id = randomUUID();
	const abort = new AbortController();

	let pending: LogLine[] = [];
	let timer: NodeJS.Timeout | null = null;
	const flush = (extra: Partial<LogChunk> = {}): void => {
		if (timer) clearTimeout(timer);
		timer = null;
		if (pending.length || extra.notice || extra.ended) send(K8S.LOG_DATA, { id, lines: pending, ...extra } satisfies LogChunk);
		pending = [];
	};
	const push = (line: LogLine): void => {
		pending.push(line);
		if (pending.length > MAX_PENDING) pending.splice(0, pending.length - MAX_PENDING);
		timer ??= setTimeout(() => flush(), FLUSH_MS);
	};
	const close = (): void => {
		abort.abort();
		if (timer) clearTimeout(timer);
		logs.delete(id);
		session.closers.delete(close);
	};
	logs.set(id, close);
	session.closers.add(close);

	const follow = async (namespace: string, pod: string, container: string): Promise<void> => {
		const response = await session.http.open(pathOfRef(session, { type: 'pods', namespace, name: pod }, 'log'), {
			accept: '*/*',
			signal: abort.signal,
			timeoutMs: STREAM_TIMEOUT_MS,
			query: { container, follow: request.follow && !request.previous, previous: request.previous || undefined, timestamps: true, tailLines: request.tailLines },
		});
		const reader = lineReader((time, text) => push({ time, namespace, pod, container, text }));
		await new Promise<void>((resolve, reject) => {
			response.on('data', reader.write);
			response.on('end', resolve);
			response.on('error', reject);
		});
		reader.end();
	};
	const streams = shown.flatMap(({ pod }) => {
		const all = containersOf(pod);
		// Without a pick: the app's containers; init containers only on request.
		const wanted = request.container ? all.filter(c => c === request.container) : (pod.spec?.containers ?? []).map((c: { name: string }) => c.name as string);
		return wanted.map((container: string) =>
			follow(pod.metadata.namespace, pod.metadata.name, container).catch(err => {
				if (!abort.signal.aborted) flush({ notice: `${pod.metadata.name}/${container}: ${explain(err, session.server)}` });
			}),
		);
	});
	for (const { ref, reason } of missing) flush({ notice: `${ref.name}: ${explain(reason, session.server)}` });
	void Promise.all(streams).then(() => {
		if (abort.signal.aborted) return;
		flush({ ended: true });
		close();
	});
	return { id, sources: shown.map(({ target, pod }) => ({ target, namespace: pod.metadata.namespace, pod: pod.metadata.name, containers: containersOf(pod) })), skipped: pods.length - shown.length };
}
export const closeLogs = (id: string): void => logs.get(id)?.();

// ---- shells ----

interface Shell {
	input: PassThrough;
	output: Writable & { rows: number; columns: number };
	close: () => void;
}
const shells = new Map<string, Shell>();
/** bash where there is one, else sh. */
const SHELL = ['/bin/sh', '-c', 'TERM=xterm-256color; export TERM; if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'];

export async function openShell(clusterId: string, request: ShellRequest, send: Send): Promise<string> {
	const session = writableSession(clusterId);
	const id = randomUUID();
	const emit = (event: Omit<ShellEvent, 'id'>): void => send(K8S.SHELL_DATA, { id, ...event } satisfies ShellEvent);
	const output = Object.assign(
		new Writable({
			write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
				emit({ data: new Uint8Array(chunk) });
				done();
			},
		}),
		{ rows: request.rows, columns: request.cols },
	);
	const container = request.debugImage ? await startDebug(session, request.namespace, request.pod, request.container ?? '', request.debugImage) : (request.container ?? '');
	const run = (command: string[], tty: boolean, ended: (status: V1Status) => void): ReturnType<Exec['exec']> =>
		new Exec(session.config).exec(encodeURIComponent(request.namespace), encodeURIComponent(request.pod), container, command, tty ? output : new PassThrough().resume(), tty ? output : null, tty ? input : null, tty, ended);
	/** Lets the container end that was made for this shell. */
	const endDebug = (): void => {
		if (request.debugImage) void run(END_DEBUG, false, () => undefined).catch(() => connectionLog(clusterId).warn(`The debug container ${container} ends by itself within ${DEBUG_HOURS} hours`));
	};
	const input = new PassThrough();
	let exit: string | null = null;
	const socket = await run(SHELL, true, status => {
		exit = status.status === 'Success' ? '' : (status.message ?? 'The shell ended with an error');
	}).catch((err: { message?: string; error?: unknown }) => {
		endDebug();
		throw err.error ?? new Error(err.message || 'The shell could not be opened');
	});
	const close = (): void => {
		const shell = shells.delete(id);
		session.closers.delete(close);
		socket.close();
		if (shell) endDebug();
	};
	socket.onclose = () => {
		emit({ exit: exit ?? 'The connection was closed' });
		close();
	};
	shells.set(id, { input, output, close });
	session.closers.add(close);
	connectionLog(clusterId).info(`Shell opened in ${request.namespace}/${request.pod}`);
	return id;
}
export const shellInput = (id: string, data: string): void => void shells.get(id)?.input.write(data);
export function resizeShell(id: string, cols: number, rows: number): void {
	const shell = shells.get(id);
	if (!shell || !(cols > 0) || !(rows > 0)) return;
	Object.assign(shell.output, { columns: cols, rows });
	shell.output.emit('resize');
}
export const closeShell = (id: string): void => shells.get(id)?.close();

// ---- port forwards ----

const forwards = new Map<string, { info: PortForwardInfo; close: () => void }>();
let announce: () => void = () => undefined;
export const onForwardsChanged = (listener: (list: PortForwardInfo[]) => void): void => {
	announce = () => listener(listForwards());
};
export const listForwards = (): PortForwardInfo[] => [...forwards.values()].map(f => ({ ...f.info }));

/** How often a forward looks whether its pod is still there. */
const WATCH_MS = 8000;
const WATCH_WAITING_MS = 2000;
/** A connection made while pods are being replaced is held this long. */
const HOLD_MS = 15_000;
class NoReadyPod extends Error {}

interface Target {
	pod: string;
	port: number;
	/** All pods there are, ready or not. */
	pods: string[];
}
/** The pod and its port behind a target right now: the current one as long as it is ready. A service's port is mapped to the pod's (by number or name). */
async function resolveTarget(session: KubeSession, ref: ObjectRef, port: number, current?: string): Promise<Target> {
	const found = await podsOf(session, ref);
	const pods = found.map(p => p.metadata.name);
	const pod = found.find(p => p.metadata.name === current && ready(p)) ?? found.find(ready) ?? (ref.type === 'pods' ? found[0] : undefined);
	if (!pod) throw new NoReadyPod(`No ready pod behind ${ref.name}`);
	if (ref.type !== 'services') return { pod: pod.metadata.name, port, pods };
	const service = await session.http.json<KubeObject>(pathOfRef(session, ref));
	const entry = service.spec?.ports?.find((p: { port: number }) => p.port === port);
	const target: unknown = entry?.targetPort ?? port;
	if (typeof target === 'number') return { pod: pod.metadata.name, port: target, pods };
	for (const c of pod.spec?.containers ?? []) for (const p of c.ports ?? []) if (p.name === target) return { pod: pod.metadata.name, port: p.containerPort, pods };
	throw new Error(`The pod has no port named ${String(target)}`);
}

const validPort = (port: unknown, min: number): boolean => Number.isInteger(port) && (port as number) >= min && (port as number) <= 65535;

export async function startForward(clusterId: string, request: ForwardRequest): Promise<PortForwardInfo> {
	const session = writableSession(clusterId);
	const { ref, port, localPort } = request;
	if (!validPort(port, 1) || !validPort(localPort, 0)) throw new Error('Ports go from 1 to 65535');
	const first = await resolveTarget(session, ref, port);
	const info: PortForwardInfo = { id: randomUUID(), clusterId, ref, port, localPort, pod: first.pod, state: 'ready' };
	const client = new PortForward(session.config);
	/** Open connections and the pod each one goes to; empty until that is known. */
	const sockets = new Map<net.Socket, string>();
	let closed = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	/** Takes over what was found out; tells the window only what is new. */
	const settle = (state: PortForwardInfo['state'], pod: string, error?: string): void => {
		if (closed || (info.state === state && info.pod === pod && info.error === error)) return;
		if (info.pod !== pod) connectionLog(clusterId).info(`Forward 127.0.0.1:${info.localPort} continues with pod ${pod}`);
		info.state = state;
		info.pod = pod;
		if (error) info.error = error;
		else delete info.error;
		announce();
	};
	/** Looks where the forward leads now, and moves on when its pod is gone. */
	const look = async (): Promise<Target> => {
		try {
			const target = await resolveTarget(session, ref, port, info.pod);
			// A connection to a pod that no longer exists would hang until the client gives up.
			for (const [socket, pod] of sockets) if (pod && !target.pods.includes(pod)) socket.destroy();
			settle('ready', target.pod, info.state === 'waiting' || info.pod !== target.pod ? undefined : info.error);
			return target;
		} catch (err) {
			const gone = ref.type === 'pods' && (err as { status?: number }).status === 404;
			settle('waiting', info.pod, err instanceof NoReadyPod ? undefined : gone ? `The pod ${ref.name} is gone` : explain(err, session.server));
			throw err;
		}
	};
	const watch = (): void => {
		clearTimeout(timer);
		if (!closed) timer = setTimeout(() => void look().then(watch, watch), info.state === 'waiting' ? WATCH_WAITING_MS : WATCH_MS);
	};
	const lookPatiently = async (socket: net.Socket): Promise<Target> => {
		const end = Date.now() + HOLD_MS;
		for (;;) {
			try {
				return await look();
			} catch (err) {
				if (!(err instanceof NoReadyPod) || Date.now() > end || socket.destroyed || closed) throw err;
				await new Promise(resolve => setTimeout(resolve, 1000));
			}
		}
	};

	const server = net.createServer(socket => {
		sockets.set(socket, '');
		// Held until the tunnel stands; what the client sends first must not get lost.
		socket.pause();
		socket.on('error', () => socket.destroy());
		void (async () => {
			// Resolved per connection, so the forward survives pods being replaced.
			const target = await lookPatiently(socket);
			if (socket.destroyed) return;
			sockets.set(socket, target.pod);
			const failure = new Writable({
				write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
					const text = chunk.toString('utf8').trim();
					if (text) {
						settle(info.state, info.pod, text);
						socket.destroy();
					}
					done();
				},
			});
			const input = new PassThrough();
			const ws = (await client.portForward(encodeURIComponent(info.ref.namespace ?? ''), encodeURIComponent(target.pod), [target.port], socket, failure, input)) as unknown as { close: () => void; onclose: (() => void) | null };
			if (socket.destroyed) return ws.close();
			ws.onclose = () => {
				// Ended from the other side: perhaps the pod is going away.
				if (!closed && !socket.destroyed) void look().then(watch, watch);
				socket.end();
			};
			socket.on('close', () => ws.close());
			socket.pipe(input, { end: false });
			settle('ready', target.pod);
		})().catch(err => {
			if (!(err instanceof NoReadyPod)) settle(info.state, info.pod, explain((err as { error?: unknown }).error ?? err, session.server));
			socket.destroy();
		});
		socket.on('close', () => sockets.delete(socket));
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', (err: NodeJS.ErrnoException) =>
			reject(err.code === 'EADDRINUSE' ? new Error(`Port ${localPort} is already in use on this computer`) : err.code === 'EACCES' ? new Error(`Port ${localPort} needs administrator rights`) : err),
		);
		// Only this computer: a forward must not open the cluster to the network.
		server.listen(localPort, '127.0.0.1', resolve);
	});
	info.localPort = (server.address() as net.AddressInfo).port;
	const close = (): void => {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		forwards.delete(info.id);
		session.closers.delete(close);
		server.close();
		for (const socket of sockets.keys()) socket.destroy();
		announce();
	};
	forwards.set(info.id, { info, close });
	session.closers.add(close);
	// Disconnected, or the vault locked, while it was being set up.
	if (!isCurrent(session)) {
		close();
		throw new Error('The cluster was disconnected');
	}
	connectionLog(clusterId).info(`Forwarding 127.0.0.1:${info.localPort} to ${ref.type}/${ref.name}:${port}`);
	announce();
	watch();
	return { ...info };
}
export const stopForward = (id: string): void => forwards.get(id)?.close();
export const forwardPort = (id: string): number | undefined => forwards.get(id)?.info.localPort;
