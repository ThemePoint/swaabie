import type { KubeObject, ObjectRef } from './k8s';

/** What the page "Findings" of a cluster shows: each check, and the objects that did not pass it. */

export const FINDING_CATEGORIES = ['problem', 'security', 'resilience', 'savings'] as const;
export type FindingCategory = (typeof FINDING_CATEGORIES)[number];

/** Every check and where it belongs. */
export const FINDING_CHECKS = {
	nodeNotReady: 'problem',
	nodePressure: 'problem',
	nodeCordoned: 'problem',
	podFailing: 'problem',
	podPending: 'problem',
	podRestarts: 'problem',
	workloadUnavailable: 'problem',
	jobFailed: 'problem',
	pvcPending: 'problem',
	outOfMemory: 'problem',
	memoryNearLimit: 'problem',
	autoscalerAtMax: 'problem',
	autoscalersCollide: 'problem',
	certificateExpires: 'problem',
	volumeFull: 'problem',
	dnsBlocked: 'problem',
	anonymousAccess: 'security',
	clusterAdmin: 'security',
	wildcardRole: 'security',
	privileged: 'security',
	hostAccess: 'security',
	capabilities: 'security',
	secretInEnv: 'security',
	publicService: 'security',
	runsAsRoot: 'security',
	floatingImage: 'security',
	noNetworkPolicy: 'security',
	policyNoPods: 'security',
	budgetBlocks: 'resilience',
	singleReplica: 'resilience',
	sameNode: 'resilience',
	sameZone: 'resilience',
	noReadiness: 'resilience',
	noRequests: 'resilience',
	noMemoryLimit: 'resilience',
	noBudget: 'resilience',
	oversized: 'savings',
	unusedVolume: 'savings',
	releasedVolume: 'savings',
	unusedLoadBalancer: 'savings',
} as const satisfies Record<string, FindingCategory>;
export type FindingCheck = keyof typeof FINDING_CHECKS;

export const FINDING_LEVELS = ['high', 'medium', 'low'] as const;
export type FindingLevel = (typeof FINDING_LEVELS)[number];

export interface Finding {
	check: FindingCheck;
	level: FindingLevel;
	ref: ObjectRef;
	/** Names and numbers as the cluster writes them, the same in every language. */
	detail: string;
	/** Something the provider or Kubernetes itself put there. */
	system: boolean;
	/** ISO time something ends, for certificates. */
	until?: string;
	saving?: Saving;
}
/** A request that is much larger than what was used in the last days. Cores or bytes, for one pod. */
export interface Saving {
	container: string;
	resource: 'cpu' | 'memory';
	request: number;
	peak: number;
	suggested: number;
	replicas: number;
	/** An autoscaler measures against this request, so lowering it makes it add pods earlier. */
	autoscaled: boolean;
}
export interface FindingsReport {
	findings: Finding[];
	/** Parts that could not be read (usually missing permissions). */
	failures: string[];
}
/** From the usage of the last seven days. */
export interface UsageFindings {
	/** False: nobody keeps the past usage of this cluster (that Swaabie could ask). */
	available: boolean;
	findings: Finding[];
}

/** One version of a workload's pods. */
export interface Revision {
	number: number;
	createdAt: string | null;
	current: boolean;
	/** Pods of this version right now; null where the cluster does not say. */
	pods: number | null;
	images: string[];
	/** `kubernetes.io/change-cause`, when someone wrote one. */
	cause?: string;
	/** Against the version before; null for the oldest one known. */
	changes: RevisionChange[] | null;
}
export interface RevisionChange {
	/** `containers[web].image` */
	path: string;
	before?: string;
	after?: string;
}

/** Namespaces that Kubernetes or the cloud provider looks after. */
export const isSystemNamespace = (name: string | undefined): boolean => /^(kube-|gke-|gmp-|aks-|calico-|tigera-|eks-|amazon-)/.test(name ?? '') || ['config-management-system', 'asm-system', 'gatekeeper-system', 'azure-arc'].includes(name ?? '');

interface Expression {
	key: string;
	operator: string;
	values?: string[];
}
/** Whether a label selector of the newer kind (`matchLabels`, `matchExpressions`) picks these labels; an empty one picks all. */
export function selects(selector: { matchLabels?: Record<string, string>; matchExpressions?: Expression[] } | undefined, labels: Record<string, string> = {}): boolean {
	if (!selector) return false;
	return (
		Object.entries(selector.matchLabels ?? {}).every(([k, v]) => labels[k] === v) &&
		(selector.matchExpressions ?? []).every(e => {
			const has = e.key in labels;
			if (e.operator === 'In') return has && !!e.values?.includes(labels[e.key]);
			if (e.operator === 'NotIn') return !has || !e.values?.includes(labels[e.key]);
			return e.operator === 'Exists' ? has : !has;
		})
	);
}

/** Every value of a pod template by its path. Lists of named things go by name, so an added container does not shift the others. */
function flatten(value: unknown, path: string, into: Map<string, string>): void {
	if (Array.isArray(value)) {
		const names = value.map(v => (v && typeof v === 'object' ? ((v as Record<string, unknown>).name ?? (v as Record<string, unknown>).mountPath ?? (v as Record<string, unknown>).containerPort) : undefined));
		// The same volume may be mounted twice: then only the position tells them apart.
		const named = value.length > 0 && names.every(n => n !== undefined) && new Set(names).size === names.length;
		if (value.every(v => v === null || typeof v !== 'object')) return void into.set(path, value.join(' '));
		value.forEach((v, i) => flatten(v, `${path}[${named ? String(names[i]) : i}]`, into));
	} else if (value && typeof value === 'object') {
		for (const [key, child] of Object.entries(value)) flatten(child, path ? `${path}.${key}` : key, into);
	} else if (value !== undefined && value !== null) into.set(path, String(value));
}

/** What is different between two trees of values, by path. */
export function valueChanges(before: unknown, after: unknown): RevisionChange[] {
	const [old, now] = [before, after].map(v => {
		const values = new Map<string, string>();
		flatten(v, '', values);
		return values;
	});
	return [...new Set([...now.keys(), ...old.keys()])]
		.filter(path => old.get(path) !== now.get(path))
		.map(path => ({ path, before: old.get(path), after: now.get(path) }))
		.sort((a, b) => a.path.localeCompare(b.path));
}

/** What is different between two pod templates, in words of their YAML. */
export function templateChanges(before: KubeObject['spec'], after: KubeObject['spec']): RevisionChange[] {
	const read = (template: KubeObject['spec']): Map<string, string> => {
		const values = new Map<string, string>();
		flatten(template?.spec, '', values);
		const labels = { ...template?.metadata?.labels };
		delete labels['pod-template-hash'];
		flatten(labels, 'labels', values);
		flatten(template?.metadata?.annotations, 'annotations', values);
		// The name an entry was found by says nothing by itself.
		for (const path of [...values.keys()]) if (path.endsWith(`[${values.get(path)}].name`)) values.delete(path);
		return values;
	};
	const [old, now] = [read(before), read(after)];
	return [...new Set([...now.keys(), ...old.keys()])]
		.filter(path => old.get(path) !== now.get(path))
		.map(path => ({ path: path.replace(/(env\[[^\]]+\])\.value$/, '$1'), before: old.get(path), after: now.get(path) }))
		.sort((a, b) => Number(b.path.endsWith('.image')) - Number(a.path.endsWith('.image')) || a.path.localeCompare(b.path));
}
