import { stringify } from 'yaml';
import type { CopilotStep, CopilotToolName } from '../../shared/copilot';
import { FINDING_CATEGORIES, FINDING_CHECKS, type Finding, type FindingsReport } from '../../shared/findings';
import type { KubeEvent, KubeObject, ListRequest, ObjectRef, ObjectUsage, Overview, ResourceTable, ResourceType } from '../../shared/k8s';
import type { ToolCall, ToolResult, ToolSpec } from './providers';
import { HIDDEN, isCredentialName, redact, scrubText } from './redact';

/**
 * What the copilot can do: read from connected clusters, nothing else. There is no tool that changes,
 * runs or connects anything, and ToolHost has no way to. Every answer is masked (redact.ts) and cut
 * here, before it becomes part of a request to the provider.
 */
const cluster = { type: 'string', description: 'Id of a connected cluster, from list_clusters or the <window> part of the question' };
const type = { type: 'string', description: 'Plural and group as kubectl writes it: pods, services, deployments.apps, jobs.batch, ingresses.networking.k8s.io. See list_resource_types for others.' };
const namespace = { type: 'string', description: 'Needed for namespaced kinds' };
const name = { type: 'string' };

const LIST_DEFAULT = 100;
const LIST_MAX = 300;
const LINES_DEFAULT = 100;
const LINES_MAX = 500;
/** Characters of one answer. */
const ANSWER_MAX = 24_000;
/** Characters of a log that are looked at; much more than is kept, so nothing is cut in half in what is. */
const LOG_MAX = 200_000;
const EVENTS_MAX = 50;
const FINDINGS_MAX = 120;
const TYPES_MAX = 300;
const TIMEOUT_MS = 60_000;

const spec = (tool: CopilotToolName, description: string, properties: Record<string, unknown>, required: string[]): ToolSpec => ({ name: tool, description, parameters: { type: 'object', properties, required, additionalProperties: false } });

export const TOOL_SPECS: ToolSpec[] = [
	spec('list_clusters', 'Lists the clusters in Swaabie: id, name, environment, whether it is connected, Kubernetes version and distribution. Only connected ones can be read.', {}, []),
	spec('list_resource_types', 'Lists the kinds a cluster serves, custom resources included.', { cluster_id: cluster, query: { type: 'string', description: 'Only kinds whose name or group contains this' } }, ['cluster_id']),
	spec(
		'list_objects',
		`Lists objects of one kind with the columns of kubectl get (and CPU and memory in use for pods and nodes). At most ${LIST_MAX} rows, ${LIST_DEFAULT} by default. Narrow it down instead of reading everything.`,
		{
			cluster_id: cluster,
			type,
			namespace: { type: 'string', description: 'Leave out for all namespaces' },
			label_selector: { type: 'string', description: 'E.g. app=web,tier!=db' },
			contains: { type: 'string', description: 'Only rows that contain this text, e.g. part of a name or a status such as CrashLoopBackOff' },
			limit: { type: 'integer', description: `1–${LIST_MAX}` },
		},
		['cluster_id', 'type'],
	),
	spec('get_object', `Reads one object as YAML, status included. Values of Secrets and everything that looks like a credential read ${HIDDEN}; they cannot be read.`, { cluster_id: cluster, type, namespace, name }, ['cluster_id', 'type', 'name']),
	spec(
		'get_events',
		`Events, newest first, at most ${EVENTS_MAX}: of one object (type and name), or of a namespace or the whole cluster (then only warnings, unless all is true).`,
		{ cluster_id: cluster, type, namespace: { type: 'string' }, name, all: { type: 'boolean' } },
		['cluster_id'],
	),
	spec(
		'get_logs',
		`The last log lines of a pod, or of up to three pods of a workload or service (those with trouble first). ${LINES_DEFAULT} lines per container by default, at most ${LINES_MAX}. Set previous to read the run before the last restart, which says why a container crashed.`,
		{ cluster_id: cluster, type, namespace, name, container: { type: 'string', description: 'Leave out for all containers; needed for init containers' }, previous: { type: 'boolean' }, lines: { type: 'integer', description: `1–${LINES_MAX}` } },
		['cluster_id', 'type', 'namespace', 'name'],
	),
	spec('get_overview', 'The state of a cluster: nodes, pods, capacity (requested and used), what needs attention, recent warnings. A good first look.', { cluster_id: cluster }, ['cluster_id']),
	spec(
		'get_findings',
		'Checks the cluster for problems, security, resilience and possible savings, as the Findings page of Swaabie does.',
		{ cluster_id: cluster, category: { type: 'string', enum: [...FINDING_CATEGORIES] }, namespace: { type: 'string', description: 'Only findings in this namespace' } },
		['cluster_id'],
	),
	spec('get_usage', 'CPU and memory in use right now by a pod, a workload (with its pods) or a node, with requests and limits. Needs a metrics server.', { cluster_id: cluster, type, namespace, name }, ['cluster_id', 'type', 'name']),
];

export interface KnownCluster {
	id: string;
	name: string;
	environment?: string;
	connected: boolean;
	version?: string;
	distribution?: string | null;
	namespaces?: number;
}
export interface LogPart {
	pod: string;
	container: string;
	text: string;
	error?: string;
}

/** Everything the tools need from the app. Reading only; they run (and are tested) without Electron. */
export interface ToolHost {
	clusters(): KnownCluster[];
	types(id: string): ResourceType[];
	list(id: string, request: ListRequest): Promise<ResourceTable>;
	get(id: string, ref: ObjectRef): Promise<KubeObject>;
	/** Of one object, or of a namespace (none: the cluster). */
	events(id: string, of: ObjectRef | { namespace?: string; all: boolean }): Promise<KubeEvent[]>;
	/** Values of the Secrets the pods use are already taken out. */
	logs(id: string, ref: ObjectRef, options: { container?: string; previous: boolean; lines: number }, signal: AbortSignal): Promise<{ parts: LogPart[]; pods: number }>;
	overview(id: string): Promise<Overview>;
	findings(id: string): Promise<FindingsReport>;
	usage(id: string, ref: ObjectRef): Promise<ObjectUsage | null>;
}

export interface ToolRun {
	host: ToolHost;
	signal: AbortSignal;
	step: (step: CopilotStep) => void;
}

class ToolFailure extends Error {}

const str = (v: unknown, max: number = 300): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown, fallback: number, max: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(1, Math.min(max, Math.floor(v))) : fallback);
const errorText = (err: unknown): string => scrubText(String((err as Error)?.message ?? err)).slice(0, 1000);

/** Gives up when the chat is stopped, or after a minute. */
async function abortable<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
	if (signal.aborted) throw new ToolFailure('Stopped');
	let timer: ReturnType<typeof setTimeout> | undefined;
	let listener: (() => void) | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_resolve, reject) => {
				listener = (): void => reject(new ToolFailure('Stopped'));
				signal.addEventListener('abort', listener, { once: true });
				timer = setTimeout(() => reject(new ToolFailure(`No answer after ${TIMEOUT_MS / 1000} s.`)), TIMEOUT_MS);
			}),
		]);
	} finally {
		clearTimeout(timer);
		if (listener) signal.removeEventListener('abort', listener);
	}
}

function clusterFor(host: ToolHost, input: Record<string, unknown>): KnownCluster {
	const id = str(input.cluster_id);
	const all = host.clusters();
	const found = all.find(c => c.id === id) ?? all.find(c => c.name === id);
	if (!found) throw new ToolFailure(`Unknown cluster "${id}". Call list_clusters for the ids.`);
	if (!found.connected) throw new ToolFailure(`"${found.name}" is not connected. Only the user can connect it, in the explorer.`);
	return found;
}

/** `deployments.apps`; also understands `deployments` and `Deployment`. */
function typeFor(host: ToolHost, c: KnownCluster, input: Record<string, unknown>): ResourceType {
	const wanted = str(input.type).toLowerCase();
	const types = host.types(c.id);
	const found = types.find(t => t.key === wanted) ?? types.find(t => t.plural === wanted && !t.custom) ?? types.find(t => t.kind.toLowerCase() === wanted && !t.custom) ?? types.find(t => t.plural === wanted || t.kind.toLowerCase() === wanted);
	if (!found) throw new ToolFailure(`The cluster does not serve "${wanted}". Call list_resource_types.`);
	// OpenShift names its access tokens by the token itself.
	if (/(^|\.)oauth\.openshift\.io$/.test(found.group)) throw new ToolFailure(`${found.key} holds credentials and cannot be read here.`);
	return found;
}

function refFor(host: ToolHost, c: KnownCluster, input: Record<string, unknown>): ObjectRef {
	const t = typeFor(host, c, input);
	const ref: ObjectRef = { type: t.key, ...(t.namespaced && str(input.namespace) ? { namespace: str(input.namespace) } : {}), name: str(input.name) };
	if (!ref.name) throw new ToolFailure('`name` is required.');
	if (t.namespaced && !ref.namespace) throw new ToolFailure('`namespace` is required for this kind.');
	return ref;
}

const cutEnd = (text: string, max: number = ANSWER_MAX): string => (text.length > max ? `${text.slice(0, max)}\n… (cut, ${text.length - max} more characters)` : text);
const where = (ref: ObjectRef): string => `${ref.type} ${ref.namespace ? `${ref.namespace}/` : ''}${ref.name}`;
const cpu = (n: number | null): string => (n === null ? 'not set' : `${Math.round(n * 1000)}m`);
const mib = (n: number | null): string => (n === null ? 'not set' : `${Math.round(n / 2 ** 20)}Mi`);
const eventLine = (e: KubeEvent, withObject: boolean): string =>
	[e.lastSeen ?? '', e.type, e.reason, ...(withObject && e.object ? [`${e.object.kind} ${e.object.namespace ? `${e.object.namespace}/` : ''}${e.object.name}`] : []), `×${e.count}`, scrubText(e.message).replace(/\s+/g, ' ').slice(0, 400)].join(
		' | ',
	);

function table(result: ResourceTable, input: Record<string, unknown>, showNamespace: boolean): { text: string; count: number } {
	const shown = result.columns.map((c, i) => ({ name: c.name, i })).filter(({ i, name: n }) => result.columns[i].priority === 0 && !/^namespace$/i.test(n));
	const needle = str(input.contains).toLowerCase();
	const lines = result.rows.map(row =>
		[
			...(showNamespace ? [row.namespace ?? ''] : []),
			...shown.map(({ name: column, i }) => {
				const cell = row.cells[i] ?? '';
				// A custom kind may print anything; "Secret" as a column holds the name of one.
				return typeof cell === 'string' ? (isCredentialName(column) && !/^secrets?$/i.test(column) && cell ? HIDDEN : scrubText(cell).replace(/\s+/g, ' ').slice(0, 300)) : String(cell);
			}),
			...(result.hasUsage ? [row.usage ? cpu(row.usage.cpu) : '', row.usage ? mib(row.usage.memory) : ''] : []),
			...(row.deleting ? ['(being deleted)'] : []),
		].join(' | '),
	);
	const matching = needle ? lines.filter(l => l.toLowerCase().includes(needle)) : lines;
	const rows = matching.slice(0, int(input.limit, LIST_DEFAULT, LIST_MAX));
	const head = [...(showNamespace ? ['NAMESPACE'] : []), ...shown.map(c => c.name.toUpperCase()), ...(result.hasUsage ? ['CPU USED', 'MEMORY USED'] : [])].join(' | ');
	const note = `(${rows.length} of ${matching.length}${result.truncated ? '+' : ''}${needle ? ' matching' : ''} objects)`;
	return { text: [head, ...rows, note].join('\n'), count: rows.length };
}

type Outcome = { content: string; count?: number };

async function execute(tool: CopilotToolName, input: Record<string, unknown>, run: ToolRun, base: CopilotStep): Promise<Outcome> {
	const { host, signal } = run;
	if (tool === 'list_clusters') {
		const list = host.clusters();
		return { content: JSON.stringify(list), count: list.length };
	}
	const c = clusterFor(host, input);
	base.args.cluster = c.name;
	const showing = (args: Record<string, string>): void => {
		Object.assign(base.args, args);
		run.step({ ...base, args: { ...base.args } });
	};
	const target = (): ObjectRef => {
		const ref = refFor(host, c, input);
		showing({ type: ref.type, name: ref.name });
		return ref;
	};
	switch (tool) {
		case 'list_resource_types': {
			showing({});
			const query = str(input.query).toLowerCase();
			const types = host.types(c.id).filter(t => !query || `${t.key} ${t.kind}`.toLowerCase().includes(query));
			return {
				content: [...types.slice(0, TYPES_MAX).map(t => `${t.key} (${t.kind}${t.namespaced ? '' : ', cluster-wide'})`), ...(types.length > TYPES_MAX ? [`(${types.length - TYPES_MAX} more, use query)`] : [])].join('\n') || 'None.',
				count: types.length,
			};
		}
		case 'list_objects': {
			const t = typeFor(host, c, input);
			const ns = t.namespaced ? str(input.namespace) : '';
			showing({ type: t.key });
			const result = await abortable(signal, host.list(c.id, { type: t.key, ...(ns ? { namespace: ns } : {}), ...(str(input.label_selector, 1000) ? { labelSelector: str(input.label_selector, 1000) } : {}) }));
			const { text, count } = table(result, input, t.namespaced && !ns);
			return { content: cutEnd(text), count };
		}
		case 'get_object': {
			const ref = target();
			const object = redact(await abortable(signal, host.get(c.id, ref))) as KubeObject;
			// Every image a node ever pulled: long and never the question.
			if (ref.type === 'nodes' && object.status) delete object.status.images;
			return { content: cutEnd(stringify(object, { lineWidth: 0, aliasDuplicateObjects: false })) };
		}
		case 'get_events': {
			const ref = str(input.name) ? target() : null;
			if (!ref) showing({ name: str(input.namespace) || c.name });
			const found = await abortable(signal, host.events(c.id, ref ?? { ...(str(input.namespace) ? { namespace: str(input.namespace) } : {}), all: input.all === true }));
			const lines = found.slice(0, EVENTS_MAX).map(e => eventLine(e, !ref));
			return { content: cutEnd([...lines, `(${lines.length} of ${found.length} events; the cluster forgets them after about an hour)`].join('\n')), count: lines.length };
		}
		case 'get_logs': {
			const ref = target();
			const { parts, pods } = await abortable(signal, host.logs(c.id, ref, { ...(str(input.container) ? { container: str(input.container) } : {}), previous: input.previous === true, lines: int(input.lines, LINES_DEFAULT, LINES_MAX) }, signal));
			if (!parts.length) return { content: pods ? 'No such container.' : 'There are no pods.', count: 0 };
			const room = Math.floor(ANSWER_MAX / parts.length);
			const text = parts.map(p => {
				const masked = scrubText(p.text.slice(-LOG_MAX)).trimEnd();
				// The end is what matters in a log.
				const kept = masked.length > room ? `… (older lines cut)\n${masked.slice(-room)}` : masked;
				return `== ${p.pod} / ${p.container}\n${p.error ? `(${errorText(p.error)})` : kept || '(no output)'}`;
			});
			return { content: [...text, ...(pods > new Set(parts.map(p => p.pod)).size ? [`(it has ${pods} pods)`] : [])].join('\n\n'), count: parts.reduce((n, p) => n + (p.text ? p.text.trimEnd().split('\n').length : 0), 0) };
		}
		case 'get_overview': {
			showing({});
			const o = await abortable(signal, host.overview(c.id));
			const { warnings, attention, ...numbers } = o;
			return { content: cutEnd(JSON.stringify({ ...(redact(numbers) as object), attention: redact(attention.slice(0, 60)), moreAttention: Math.max(0, attention.length - 60), warnings: warnings.map(e => eventLine(e, true)) })) };
		}
		case 'get_findings': {
			showing({});
			const { findings, failures } = await abortable(signal, host.findings(c.id));
			const category = str(input.category);
			const ns = str(input.namespace);
			const order = { high: 0, medium: 1, low: 2 } as const;
			const line = (f: Finding): string => [f.level, FINDING_CHECKS[f.check], f.check, where(f.ref), scrubText(f.detail).slice(0, 300), ...(f.until ? [`until ${f.until}`] : [])].filter(Boolean).join(' | ');
			// How a provider builds its own parts is no finding, a problem there is.
			const wanted = findings
				.filter(f => (!f.system || FINDING_CHECKS[f.check] === 'problem') && (!category || FINDING_CHECKS[f.check] === category) && (!ns || f.ref.namespace === ns || (f.ref.type === 'namespaces' && f.ref.name === ns)))
				.sort((a, b) => order[a.level] - order[b.level]);
			const lines = wanted.slice(0, FINDINGS_MAX).map(line);
			return { content: cutEnd([...lines, `(${lines.length} of ${wanted.length} findings)`, ...failures.map(f => `Could not be checked: ${scrubText(f)}`)].join('\n')), count: wanted.length };
		}
		case 'get_usage': {
			const ref = target();
			const u = await abortable(signal, host.usage(c.id, ref));
			if (!u) return { content: 'Nothing is measured for it (yet).' };
			const line = (row: ObjectUsage['total']): string =>
				`${row.name}: CPU ${cpu(row.cpu)} (request ${cpu(row.cpuRequest)}, limit ${cpu(row.cpuLimit)}), memory ${mib(row.memory)} (request ${mib(row.memoryRequest)}, limit ${mib(row.memoryLimit)})`;
			return { content: cutEnd([`Total ${line(u.total)}`, ...(ref.type === 'nodes' ? ['(limit: what the node can give)'] : []), ...u.parts.slice(0, 100).map(line), ...(u.replicas ? [`Pods: ${JSON.stringify(u.replicas)}`] : [])].join('\n')) };
		}
	}
}

/** Marks where data of the cluster starts and ends; nothing in it can end it early. */
const fenced = (content: string): string => `<cluster_data>\n${content.replace(/<(\/?)cluster_data/gi, '<$1cluster-data')}\n</cluster_data>`;

/** Runs one tool call; failures go back to the model as an error result, and to the chat as a failed step. */
export async function runTool(call: ToolCall, run: ToolRun): Promise<ToolResult> {
	const base: CopilotStep = { id: call.id, tool: call.name, status: 'running', args: {} };
	const result = (content: string, isError: boolean): ToolResult => ({ id: call.id, name: call.name, content: fenced(content), isError, ...(call.providerId ? { providerId: call.providerId } : {}) });
	if (!TOOL_SPECS.some(t => t.name === call.name)) {
		run.step({ ...base, status: 'error', error: 'Unknown tool' });
		return result(`Unknown tool "${call.name}".`, true);
	}
	if (call.invalid) {
		run.step({ ...base, status: 'error', error: 'Invalid arguments' });
		return result('The arguments were incomplete. Call the tool again with complete arguments.', true);
	}
	try {
		const { content, count } = await execute(call.name as CopilotToolName, call.input ?? {}, run, base);
		run.step({ ...base, ...(count !== undefined ? { count } : {}), status: 'done' });
		return result(content, false);
	} catch (err) {
		const message = errorText(err);
		run.step({ ...base, status: 'error', error: message.slice(0, 300) });
		return result(message, true);
	}
}
