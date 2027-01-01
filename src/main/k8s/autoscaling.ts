import { collisionsOf, HPA, modeOf, readActivation, readRescale, RESOURCES, scaledBy, targetsOf, VPA, type Advice, type AutoscalingReport, type ScaleTrigger } from '../../shared/autoscaling';
import { parseQuantity, selectorOf, type KubeObject, type ObjectRef, type ResourceType, type TableColumn, type TableRow } from '../../shared/k8s';
import { isPaused, SCALED_OBJECT } from '../../shared/keda';
import { ApiError } from './http';
import { podSpecOf, readKind, refOf, type Any } from './read';
import { pathOf, pathOfRef } from './resources';
import { sessionOf, type KubeSession } from './sessions';

/** Everything that scales one workload: how many pods, how big they are, and what set it off. */

const MAX_TRIGGERS = 50;

function typeOfTarget(session: KubeSession, target: ReturnType<typeof scaledBy>): ResourceType | undefined {
	const group = target?.apiVersion?.includes('/') ? target.apiVersion.split('/')[0] : '';
	return [...session.types.values()].find(t => t.kind === target?.kind && t.group === group);
}

/** Pods that were evicted are gone, so only their name tells whose they were. */
function namesOf(type: string, name: string): RegExp {
	const own = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const tail = type === 'deployments.apps' ? '[a-z0-9]{1,10}-[a-z0-9]{5}' : type === 'statefulsets.apps' ? '\\d+' : '[a-z0-9]{5}';
	return new RegExp(`^${own}-${tail}$`);
}

interface RawEvent {
	metadata: { creationTimestamp?: string };
	involvedObject?: { name?: string };
	message?: string;
	lastTimestamp?: string | null;
	eventTime?: string | null;
	series?: { lastObservedTime?: string };
}
async function readTriggers(session: KubeSession, namespace: string, workload: ObjectRef, hpa: KubeObject | undefined, vpa: KubeObject | undefined, keda: KubeObject | undefined): Promise<ScaleTrigger[]> {
	const read = async (fieldSelector: string, turn: (e: RawEvent) => Omit<ScaleTrigger, 'at' | 'message'> | null): Promise<ScaleTrigger[]> => {
		// Not everyone may read events; the rest is worth showing without.
		const found = await session.http.json<{ items: RawEvent[] }>(`/api/v1/namespaces/${encodeURIComponent(namespace)}/events`, { query: { fieldSelector, limit: 500 } }).catch(() => ({ items: [] }));
		return found.items.flatMap(e => {
			const at = Date.parse(e.lastTimestamp ?? e.series?.lastObservedTime ?? e.eventTime ?? e.metadata.creationTimestamp ?? '');
			const trigger = turn(e);
			return trigger && at ? [{ at, message: e.message ?? '', ...trigger }] : [];
		});
	};
	const mine = namesOf(workload.type, workload.name);
	const byVpa = (reason: string, why: 'evicted' | 'resized'): Promise<ScaleTrigger[]> => read(`reason=${reason}`, e => (mine.test(e.involvedObject?.name ?? '') ? { by: 'vpa', why, pod: e.involvedObject!.name } : null));
	/** It may only name the metric, which starts with the number of the trigger. */
	const triggerOf = (by: string | undefined): string | undefined => keda?.spec?.triggers?.[Number(/^s(\d+)-/.exec(by ?? '')?.[1] ?? NaN)]?.type ?? by;
	const byKeda = (reason: string, why: 'started' | 'stopped'): Promise<ScaleTrigger[]> =>
		read(`reason=${reason},involvedObject.name=${keda!.metadata.name}`, e => {
			const found = readActivation(e.message ?? '');
			return { by: 'keda', why, ...found, metric: triggerOf(found.metric) };
		});
	const parts = await Promise.all([
		hpa ? read(`reason=SuccessfulRescale,involvedObject.kind=HorizontalPodAutoscaler,involvedObject.name=${hpa.metadata.name}`, e => ({ by: 'hpa', ...readRescale(e.message ?? '') })) : [],
		keda ? byKeda('KEDAScaleTargetActivated', 'started') : [],
		keda ? byKeda('KEDAScaleTargetDeactivated', 'stopped') : [],
		vpa ? byVpa('EvictedByVPA', 'evicted') : [],
		vpa ? byVpa('InPlaceResizedByVPA', 'resized') : [],
	]);
	return parts
		.flat()
		.sort((a, b) => b.at - a.at)
		.slice(0, MAX_TRIGGERS);
}

/** The containers as they run: a vertical autoscaler changes the pods, not their template. */
async function containersOf(session: KubeSession, namespace: string, object: KubeObject): Promise<Any[]> {
	const template: Any[] = podSpecOf(object)?.containers ?? [];
	const labelSelector = selectorOf(object);
	if (!labelSelector) return template;
	const pods = await session.http.json<{ items: KubeObject[] }>(`/api/v1/namespaces/${encodeURIComponent(namespace)}/pods`, { query: { labelSelector, limit: 500 } }).catch(() => ({ items: [] as KubeObject[] }));
	const newest = pods.items.filter(p => !p.metadata.deletionTimestamp && !['Succeeded', 'Failed'].includes(p.status?.phase)).sort((a, b) => String(b.metadata.creationTimestamp).localeCompare(String(a.metadata.creationTimestamp)))[0];
	return newest?.spec?.containers ?? template;
}

function adviceOf(vpa: KubeObject, containers: Any[], template: Any[]): Advice[] {
	return ((vpa.status?.recommendation?.containerRecommendations ?? []) as Any[])
		.filter(r => !containers.length || containers.some(c => c.name === r.containerName))
		.flatMap(r =>
			RESOURCES.filter(x => r.target?.[x] !== undefined).map((resource): Advice => {
				const amount = (value: unknown): number | null => (value === undefined ? null : parseQuantity(value));
				const own = template.find(c => c.name === r.containerName);
				return {
					container: r.containerName,
					resource,
					request: amount(containers.find(c => c.name === r.containerName)?.resources?.requests?.[resource]),
					set: own ? { request: amount(own.resources?.requests?.[resource]), limit: amount(own.resources?.limits?.[resource]) } : null,
					target: parseQuantity(r.target[resource]),
					lower: amount(r.lowerBound?.[resource]),
					upper: amount(r.upperBound?.[resource]),
				};
			}),
		);
}

/** For a workload or one of its autoscalers. */
export async function autoscaling(id: string, ref: ObjectRef): Promise<AutoscalingReport> {
	const session = sessionOf(id);
	const namespace = ref.namespace ?? '';
	const object = await session.http.json<KubeObject>(pathOfRef(session, ref));
	const isScaler = ref.type === HPA || ref.type === VPA || ref.type === SCALED_OBJECT;
	const target = isScaler ? scaledBy(object) : { kind: session.types.get(ref.type)!.kind, name: ref.name };
	const type = isScaler ? typeOfTarget(session, target) : session.types.get(ref.type);
	const find = async (key: string): Promise<KubeObject | undefined> => {
		if (ref.type === key) return object;
		return (await readKind(session, key, namespace))?.find(o => scaledBy(o)?.name === target?.name && scaledBy(o)?.kind === target?.kind);
	};
	const workload: ObjectRef | null = type && target ? { type: type.key, namespace, name: target.name } : null;
	const [hpa, vpa, keda, scaled] = await Promise.all([
		find(HPA),
		find(VPA),
		find(SCALED_OBJECT),
		!isScaler
			? object
			: workload && type
				? session.http.json<KubeObject>(pathOf(type, namespace, workload.name)).catch((err: unknown) => {
						if (err instanceof ApiError && (err.status === 404 || err.status === 403)) return null;
						throw err;
					})
				: null,
	]);
	const [containers, triggers] = await Promise.all([vpa && scaled ? containersOf(session, namespace, scaled) : [], workload && (hpa || vpa || keda) ? readTriggers(session, namespace, workload, hpa, vpa, keda) : []]);
	return {
		workload: scaled ? workload : null,
		hpa: hpa ? { ref: refOf(HPA, hpa), targets: targetsOf(hpa) } : null,
		vpa: vpa ? { ref: refOf(VPA, vpa), mode: modeOf(vpa), advice: adviceOf(vpa, containers, (scaled && podSpecOf(scaled)?.containers) ?? []) } : null,
		keda: keda ? { ref: refOf(SCALED_OBJECT, keda), paused: isPaused(keda) } : null,
		collisions:
			hpa && vpa
				? collisionsOf(
						vpa,
						hpa,
						containers.map(c => c.name),
					)
				: [],
		triggers,
	};
}

/** The printed columns leave out the workload, and only know the first container. */
export function addVerticalColumns(columns: TableColumn[], rows: TableRow[], objects: KubeObject[]): void {
	const byUid = new Map(objects.map(o => [o.metadata.uid as string, o]));
	const [cpu, memory] = ['CPU', 'Mem'].map(name => columns.findIndex(c => c.name === name));
	for (const row of rows) {
		const object = byUid.get(row.uid);
		const target = object && scaledBy(object);
		if (object?.status?.recommendation) {
			const sum = (resource: 'cpu' | 'memory'): number => ((object.status.recommendation.containerRecommendations ?? []) as Any[]).reduce((n, r) => n + parseQuantity(r.target?.[resource]), 0);
			if (cpu >= 0) row.cells[cpu] = `${Math.round(sum('cpu') * 1000)}m`;
			if (memory >= 0) row.cells[memory] = `${Math.round(sum('memory') / 2 ** 20)}Mi`;
		}
		row.cells.splice(1, 0, target ? `${target.kind}/${target.name}` : '');
	}
	columns.splice(1, 0, { name: 'Reference', type: 'string', priority: 0 });
}
