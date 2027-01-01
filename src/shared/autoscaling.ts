import { parseQuantity, type KubeObject, type ObjectRef } from './k8s';
import { SCALED_OBJECT } from './keda';

/** What an autoscaler watches, and where each value stands against its target. */
export interface ScaleTarget {
	name: string;
	/** `percent` of the requests; the others are amounts. */
	unit: 'percent' | 'cpu' | 'bytes' | 'number';
	/** Null: not measured (yet). */
	current: number | null;
	target: number;
	/** The trigger of KEDA it comes from, counted from 0. */
	trigger?: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const SOURCES = ['resource', 'containerResource', 'pods', 'object', 'external'] as const;
const ORDER = ['cpu', 'memory'];
const rank = (t: ScaleTarget): number => (ORDER.indexOf(t.name) + ORDER.length + 1) % (ORDER.length + 1);

export const shareOf = (t: ScaleTarget): number | null => (t.current === null || !t.target ? null : t.current / t.target);

export function targetsOf(hpa: KubeObject): ScaleTarget[] {
	const { spec = {}, status = {} } = hpa;
	// autoscaling/v1 only knows this one.
	if (!spec.metrics) return spec.targetCPUUtilizationPercentage ? [{ name: 'cpu', unit: 'percent', current: status.currentCPUUtilizationPercentage ?? null, target: spec.targetCPUUtilizationPercentage }] : [];
	return (spec.metrics as Any[])
		.flatMap((metric, i): ScaleTarget[] => {
			const source = SOURCES.find(s => metric[s]);
			if (!source) return [];
			const wanted = metric[source].target ?? {};
			// The cluster reports them in the same order, and leaves a gap for what it could not read.
			const found = status.currentMetrics?.[i]?.[source]?.current ?? {};
			const resource = source === 'resource' || source === 'containerResource';
			// KEDA puts the number of its trigger in front.
			const plain: string = resource ? metric[source].name : String(metric[source].metric?.name ?? '').replace(/^s\d+-/, '');
			const name = source === 'containerResource' ? `${plain} (${metric[source].container})` : plain;
			const index = resource ? undefined : /^s(\d+)-/.exec(metric[source].metric?.name ?? '')?.[1];
			const trigger = index === undefined ? {} : { trigger: Number(index) };
			if (wanted.averageUtilization !== undefined) return [{ name, unit: 'percent', current: found.averageUtilization ?? null, target: wanted.averageUtilization }];
			const key = wanted.averageValue !== undefined ? 'averageValue' : 'value';
			const unit = resource && plain === 'cpu' ? 'cpu' : resource && plain === 'memory' ? 'bytes' : 'number';
			return [{ name, unit, current: found[key] === undefined ? null : parseQuantity(found[key]), target: parseQuantity(wanted[key]), ...trigger }];
		})
		.sort((a, b) => rank(a) - rank(b));
}

// ---- the two kinds, and where they get in each other's way ----

export const HPA = 'horizontalpodautoscalers.autoscaling';
export const VPA = 'verticalpodautoscalers.autoscaling.k8s.io';
/** What can have both. */
export const SCALED = [HPA, VPA, SCALED_OBJECT, 'deployments.apps', 'statefulsets.apps', 'daemonsets.apps'] as const;
export const RESOURCES = ['cpu', 'memory'] as const;
export type ScaledResource = (typeof RESOURCES)[number];

/** The workload an autoscaler looks after, as it names it. */
export const scaledBy = (autoscaler: KubeObject): { apiVersion?: string; kind: string; name: string } | undefined => {
	const target = autoscaler.spec?.scaleTargetRef ?? autoscaler.spec?.targetRef;
	// KEDA leaves out what it takes for granted.
	return target?.name ? { ...target, ...(target.kind ? {} : { apiVersion: 'apps/v1', kind: 'Deployment' }) } : undefined;
};
export const VPA_MODES = ['Off', 'Initial', 'Recreate', 'Auto', 'InPlaceOrRecreate', 'InPlace'] as const;
export type VpaMode = (typeof VPA_MODES)[number];
export const modeOf = (vpa: KubeObject): VpaMode => VPA_MODES.find(m => m === vpa.spec?.updatePolicy?.updateMode) ?? 'Auto';

/** Whether a vertical autoscaler sets this request, or only would. */
export function controls(vpa: KubeObject, container: string, resource: ScaledResource): boolean {
	const policies = (vpa.spec?.resourcePolicy?.containerPolicies ?? []) as Any[];
	const policy = policies.find(p => p.containerName === container) ?? policies.find(p => p.containerName === '*');
	return policy?.mode !== 'Off' && (policy?.controlledResources?.includes(resource) ?? true);
}
/** Resources both act on: one answers load with more pods, the other with bigger ones, and each spoils the other's sums. */
export function collisionsOf(vpa: KubeObject, hpa: KubeObject, containers: string[]): ScaledResource[] {
	if (modeOf(vpa) === 'Off') return [];
	const metrics = (hpa.spec?.metrics ?? (hpa.spec?.targetCPUUtilizationPercentage ? [{ resource: { name: 'cpu' } }] : [])) as Any[];
	return RESOURCES.filter(r => metrics.some(m => (m.resource?.name === r && containers.some(c => controls(vpa, c, r))) || (m.containerResource?.name === r && controls(vpa, m.containerResource.container, r))));
}

export interface Advice {
	container: string;
	resource: ScaledResource;
	/** What the newest pod asks for; null: nothing. */
	request: number | null;
	/** What the workload itself says; null: it does not have this container. */
	set: { request: number | null; limit: number | null } | null;
	target: number;
	/** Within these it leaves a pod alone. */
	lower: number | null;
	upper: number | null;
}
export interface ScaleTrigger {
	at: number;
	by: 'hpa' | 'vpa' | 'keda';
	/** `above`, `below`: a target; `min`, `max`: the bounds were changed or passed. */
	why: 'started' | 'stopped' | 'above' | 'below' | 'min' | 'max' | 'evicted' | 'resized' | 'other';
	/** The new number of pods, and the old one where that is known. */
	size?: number;
	from?: number;
	/** Or the kind of trigger. */
	metric?: string;
	pod?: string;
	message: string;
}
export interface AutoscalingReport {
	/** Null: it does not exist, or its kind is not known here. */
	workload: ObjectRef | null;
	hpa: { ref: ObjectRef; targets: ScaleTarget[] } | null;
	vpa: { ref: ObjectRef; mode: VpaMode; advice: Advice[] } | null;
	keda: { ref: ObjectRef; paused: boolean } | null;
	collisions: ScaledResource[];
	/** Newest first; the cluster keeps them for about an hour. */
	triggers: ScaleTrigger[];
}

/** `Scaled apps/v1.Deployment shop/web from 0 to 1, triggered by cronScaler` */
export function readActivation(message: string): Pick<ScaleTrigger, 'size' | 'from' | 'metric'> {
	const [, from, size, by] = /from (\d+) to (\d+)(?:, triggered by (\S+))?/.exec(message) ?? [];
	return { ...(size ? { size: Number(size), from: Number(from) } : {}), ...(by ? { metric: by.replace(/Scaler$/, '') } : {}) };
}
/** `New size: 5; reason: cpu resource utilization (percentage of request) above target` */
export function readRescale(message: string): Pick<ScaleTrigger, 'why' | 'size' | 'metric'> {
	const [, size, reason = ''] = /^New size: (\d+); reason: (.*)$/s.exec(message) ?? [];
	const metric = /^(cpu|memory)\b/.exec(reason)?.[1] ?? /\bmetric ([^\s(]+)/.exec(reason)?.[1]?.replace(/^s\d+-/, '');
	const why = /above target$/.test(reason) ? 'above' : /below target$/.test(reason) ? 'below' : /MinReplicas/.test(reason) ? 'min' : /MaxReplicas/.test(reason) ? 'max' : 'other';
	return { why, ...(size ? { size: Number(size) } : {}), ...(metric && why === 'above' ? { metric } : {}) };
}
