import { type KubeObject, type ObjectRef } from '../../shared/k8s';
import { findings } from '../k8s/findings';
import { explain } from '../k8s/http';
import { overview } from '../k8s/overview';
import { events, get, list, pathOfRef, podsOf, readEvents } from '../k8s/resources';
import { connected, sessionOf, told, type KubeSession } from '../k8s/sessions';
import { usage } from '../k8s/usage';
import { getVaultData } from '../storage/vaultStore';
import { without } from './redact';
import type { KnownCluster, LogPart, ToolHost } from './tools';

/** How the copilot's tools reach the clusters. Only functions that read belong in here. */

const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[\\d;]*[A-Za-z]`, 'g');
const LOG_PODS = 3;
const LOG_PARTS = 8;
const LOG_BYTES = 2_000_000;

interface Container {
	name: string;
	env?: { valueFrom?: { secretKeyRef?: { name?: string } } }[];
	envFrom?: { secretRef?: { name?: string } }[];
}
interface Volume {
	secret?: { secretName?: string };
	projected?: { sources?: { secret?: { name?: string } }[] };
}

const containersOf = (pod: KubeObject): Container[] => [...(pod.spec?.containers ?? []), ...(pod.spec?.initContainers ?? [])];

/** Names of the Secrets a pod is given, as variables or files. */
function secretsOf(pod: KubeObject): string[] {
	const names = [
		...containersOf(pod).flatMap(c => [...(c.env ?? []).map(e => e.valueFrom?.secretKeyRef?.name), ...(c.envFrom ?? []).map(e => e.secretRef?.name)]),
		...((pod.spec?.volumes ?? []) as Volume[]).flatMap(v => [v.secret?.secretName, ...(v.projected?.sources ?? []).map(s => s.secret?.name)]),
	];
	return [...new Set(names.filter((n): n is string => !!n))];
}

/**
 * The values a pod could print by accident. They stay in main, only to be taken out of its logs.
 * Who may not read Secrets gets the logs with just the patterns of redact.ts applied.
 */
async function secretValues(session: KubeSession, pods: KubeObject[], signal: AbortSignal): Promise<string[]> {
	const refs = new Map<string, ObjectRef>();
	for (const pod of pods) for (const name of secretsOf(pod)) refs.set(`${pod.metadata.namespace}/${name}`, { type: 'secrets', namespace: pod.metadata.namespace, name });
	const read = await Promise.all([...refs.values()].map(ref => session.http.json<KubeObject>(pathOfRef(session, ref), { signal }).catch(() => null)));
	return read.flatMap(secret => Object.values((secret?.data ?? {}) as Record<string, string>).map(value => Buffer.from(value, 'base64').toString('utf8')));
}

async function logOf(session: KubeSession, pod: KubeObject, container: string, previous: boolean, lines: number, signal: AbortSignal): Promise<string> {
	const response = await session.http.open(pathOfRef(session, { type: 'pods', namespace: pod.metadata.namespace, name: pod.metadata.name }, 'log'), {
		accept: '*/*',
		signal,
		query: { container, previous: previous || undefined, tailLines: lines, limitBytes: LOG_BYTES, timestamps: true },
	});
	const chunks: Buffer[] = [];
	for await (const chunk of response) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString('utf8').replace(COLOURS, '');
}

interface Ended {
	terminated?: { message?: string };
	waiting?: { message?: string };
}
interface Status {
	state?: Ended;
	lastState?: Ended;
	ready?: boolean;
	restartCount?: number;
}
/** Pods with trouble first. */
function trouble(pod: KubeObject): number {
	const statuses = (pod.status?.containerStatuses ?? []) as Status[];
	return (
		(statuses.some(s => !s.ready) && pod.status?.phase !== 'Succeeded' ? 1000 : 0) +
		Math.min(
			999,
			statuses.reduce((n, s) => n + (s.restartCount ?? 0), 0),
		)
	);
}

async function readLogs(id: string, ref: ObjectRef, options: { container?: string; previous: boolean; lines: number }, signal: AbortSignal): Promise<{ parts: LogPart[]; pods: number }> {
	const session = sessionOf(id);
	const pods = (await podsOf(session, ref)).sort((a, b) => trouble(b) - trouble(a));
	const shown = pods.slice(0, LOG_PODS);
	const wanted = shown.flatMap(pod => (options.container ? containersOf(pod).filter(c => c.name === options.container) : ((pod.spec?.containers ?? []) as Container[])).map(c => ({ pod, container: c.name })));
	const secrets = await secretValues(session, shown, signal);
	const parts = await Promise.all(
		wanted.slice(0, LOG_PARTS).map(async ({ pod, container }): Promise<LogPart> => {
			const part = { pod: pod.metadata.name as string, container };
			try {
				return { ...part, text: without(await logOf(session, pod, container, options.previous, options.lines, signal), secrets) };
			} catch (err) {
				return { ...part, text: '', error: explain(err, session.server) };
			}
		}),
	);
	return { parts, pods: pods.length };
}

/** A pod may carry the end of its log as the reason it stopped; that is treated like the log. */
async function readObject(id: string, ref: ObjectRef): Promise<KubeObject> {
	const { object } = await get(id, ref);
	if (ref.type !== 'pods') return object;
	const messages = ([...(object.status?.containerStatuses ?? []), ...(object.status?.initContainerStatuses ?? [])] as Status[])
		.flatMap(s => [s.state?.terminated, s.lastState?.terminated, s.state?.waiting, s.lastState?.waiting])
		.filter((m): m is { message: string } => !!m?.message);
	if (!messages.length) return object;
	const secrets = await secretValues(sessionOf(id), [object], AbortSignal.timeout(15_000));
	for (const m of messages) m.message = without(m.message, secrets);
	return object;
}

/** Every cluster of the open account; what connecting found out only for those that are connected. */
function clusters(): KnownCluster[] {
	const { clusters: all, environments } = getVaultData();
	const live = connected();
	return all.map(c => {
		const session = live[c.id];
		const environment = c.environment ? environments.find(e => e.id === c.environment)?.name || c.environment : undefined;
		return { id: c.id, name: c.name, ...(environment ? { environment } : {}), connected: !!session, ...(session ? { version: session.version, distribution: session.distribution, namespaces: session.namespaces.length } : {}) };
	});
}

export const reader: ToolHost = {
	clusters,
	types: id => [...sessionOf(id).types.values()],
	list: (id, request) => told(id, () => list(id, request)),
	get: (id, ref) => told(id, () => readObject(id, ref)),
	events: (id, of) => told(id, async () => ('name' in of ? events(id, of) : readEvents(sessionOf(id), of.namespace, of.all ? '' : 'type=Warning'))),
	logs: (id, ref, options, signal) => told(id, () => readLogs(id, ref, options, signal)),
	overview: id => told(id, () => overview(id)),
	findings: id => told(id, () => findings(id)),
	usage: (id, ref) => told(id, () => usage(id, ref)),
};
