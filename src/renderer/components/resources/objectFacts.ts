import type { KubeObject, ObjectRef, ResourceType } from '../../../shared/k8s';
import { modeOf, scaledBy } from '../../../shared/autoscaling';
import { isPaused } from '../../../shared/keda';
import { nodeInfo } from '../../../shared/providers';
import type { Tone } from '../../resourceInfo';

/** What the overview of an object shows, read out of its YAML. */

export interface Fact {
	label: string;
	value: string;
	/** Opens this object on a click. */
	link?: ObjectRef;
	tone?: Tone;
}
export interface ContainerInfo {
	name: string;
	image: string;
	init: boolean;
	state: string;
	detail: string;
	tone: Tone;
	restarts: number;
	ports: { port: number; name?: string; protocol: string }[];
	requests: string;
	limits: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const list = (value: Any): Any[] => (Array.isArray(value) ? value : []);

/** The type key for an apiVersion and kind, if the cluster lists it. */
export function typeFor(types: ResourceType[], apiVersion: string | undefined, kind: string): ResourceType | undefined {
	const group = apiVersion?.includes('/') ? apiVersion.split('/')[0] : '';
	return types.find(t => t.kind === kind && t.group === group);
}

export function containersOf(object: KubeObject): ContainerInfo[] {
	const spec = object.kind === 'Pod' ? object.spec : (object.spec?.template?.spec ?? object.spec?.jobTemplate?.spec?.template?.spec);
	const statuses = [...list(object.status?.initContainerStatuses), ...list(object.status?.containerStatuses)];
	const amounts = (r: Any): string => [r?.cpu && `CPU ${r.cpu}`, r?.memory && `RAM ${r.memory}`].filter(Boolean).join(' · ');
	const of = (c: Any, init: boolean): ContainerInfo => {
		const status = statuses.find(s => s.name === c.name);
		const { running, waiting, terminated } = status?.state ?? {};
		const ended = terminated ?? (waiting ? status?.lastState?.terminated : undefined);
		const state = running ? 'Running' : waiting ? (waiting.reason ?? 'Waiting') : terminated ? (terminated.reason ?? 'Terminated') : '';
		const starting = waiting && ['ContainerCreating', 'PodInitializing'].includes(waiting.reason);
		return {
			name: c.name,
			image: c.image ?? '',
			init,
			state,
			detail: [waiting?.message, ended && ended.exitCode !== 0 ? `exit ${ended.exitCode}${ended.reason && ended.reason !== state ? ` (${ended.reason})` : ''}` : ''].filter(Boolean).join(' · '),
			tone: running ? (status.ready || init ? 'good' : 'warn') : waiting ? (starting ? 'warn' : 'bad') : terminated ? (terminated.exitCode === 0 ? 'idle' : 'bad') : 'idle',
			restarts: status?.restartCount ?? 0,
			ports: list(c.ports).map(p => ({ port: p.containerPort, name: p.name, protocol: p.protocol ?? 'TCP' })),
			requests: amounts(c.resources?.requests),
			limits: amounts(c.resources?.limits),
		};
	};
	return [...list(spec?.initContainers).map(c => of(c, true)), ...list(spec?.containers).map(c => of(c, false))];
}

export function factsOf(object: KubeObject, types: ResourceType[]): Fact[] {
	const { metadata: meta, spec = {}, status = {}, kind } = object;
	const ns = meta.namespace as string | undefined;
	const facts: Fact[] = [];
	const add = (label: string, value: unknown, extra: Partial<Fact> = {}): void => {
		if (value !== undefined && value !== null && value !== '') facts.push({ label, value: Array.isArray(value) ? value.join(', ') : String(value), ...extra });
	};
	for (const owner of list(meta.ownerReferences)) {
		const type = typeFor(types, owner.apiVersion, owner.kind);
		add('Owner', `${owner.kind} ${owner.name}`, type ? { link: { type: type.key, ...(type.namespaced ? { namespace: ns } : {}), name: owner.name } } : {});
	}
	switch (kind) {
		case 'Pod':
			add('Phase', status.reason ?? status.phase);
			add('Node', spec.nodeName, { link: { type: 'nodes', name: spec.nodeName } });
			add('Pod IP', status.podIP);
			add('QoS', status.qosClass);
			add('ServiceAccount', spec.serviceAccountName, { link: { type: 'serviceaccounts', namespace: ns, name: spec.serviceAccountName } });
			add('Priority', spec.priorityClassName);
			break;
		case 'Deployment':
		case 'StatefulSet':
		case 'ReplicaSet':
			add('Replicas', `${status.readyReplicas ?? 0} / ${spec.replicas ?? 1} ready`, { tone: (status.readyReplicas ?? 0) < (spec.replicas ?? 1) ? 'warn' : undefined });
			if (kind === 'Deployment') add('Updated', `${status.updatedReplicas ?? 0} / ${spec.replicas ?? 1}`);
			add('Strategy', spec.strategy?.type ?? spec.updateStrategy?.type);
			break;
		case 'DaemonSet':
			add('Pods', `${status.numberReady ?? 0} / ${status.desiredNumberScheduled ?? 0} ready`);
			add('Strategy', spec.updateStrategy?.type);
			break;
		case 'Job':
			add('Completions', `${status.succeeded ?? 0} / ${spec.completions ?? 1}`);
			add('Failed', status.failed, { tone: 'bad' });
			break;
		case 'CronJob':
			add('Schedule', [spec.schedule, spec.timeZone].filter(Boolean).join(' · '));
			add('Suspended', spec.suspend ? 'Yes' : undefined, { tone: 'warn' });
			add('Last run', status.lastScheduleTime && new Date(status.lastScheduleTime).toLocaleString());
			break;
		case 'Service':
			add('Type', spec.type);
			add('Cluster IP', list(spec.clusterIPs).join(', ') || spec.clusterIP);
			add('External', [...list(status.loadBalancer?.ingress).map(i => i.hostname ?? i.ip), ...list(spec.externalIPs), spec.externalName].filter(Boolean));
			break;
		case 'Ingress':
			add('Class', spec.ingressClassName);
			add(
				'Address',
				list(status.loadBalancer?.ingress).map(i => i.hostname ?? i.ip),
			);
			break;
		case 'Node': {
			const cloud = nodeInfo(object.metadata.labels);
			add('Pool', cloud.pool);
			add('Machine', cloud.machine && `${cloud.machine}${cloud.spot ? ' · Spot' : ''}`);
			add('Zone', cloud.zone);
			add('Kubelet', status.nodeInfo?.kubeletVersion);
			add('OS', status.nodeInfo?.osImage);
			add('Runtime', status.nodeInfo?.containerRuntimeVersion);
			add('Architecture', status.nodeInfo?.architecture);
			for (const a of list(status.addresses)) add(a.type, a.address);
			add('Allocatable', status.allocatable && `CPU ${status.allocatable.cpu} · RAM ${status.allocatable.memory} · ${status.allocatable.pods} Pods`);
			add('Scheduling', spec.unschedulable ? 'Disabled' : undefined, { tone: 'warn' });
			add(
				'Taints',
				list(spec.taints).map(x => `${x.key}${x.value ? `=${x.value}` : ''}:${x.effect}`),
			);
			break;
		}
		case 'PersistentVolumeClaim':
			add('Phase', status.phase, { tone: status.phase === 'Bound' ? undefined : 'warn' });
			add('Capacity', status.capacity?.storage ?? spec.resources?.requests?.storage);
			add('Access', spec.accessModes);
			add('StorageClass', spec.storageClassName, { link: { type: 'storageclasses.storage.k8s.io', name: spec.storageClassName } });
			add('Volume', spec.volumeName, { link: { type: 'persistentvolumes', name: spec.volumeName } });
			break;
		case 'PersistentVolume':
			add('Phase', status.phase);
			add('Capacity', spec.capacity?.storage);
			add('Reclaim', spec.persistentVolumeReclaimPolicy);
			add('Claim', spec.claimRef && `${spec.claimRef.namespace}/${spec.claimRef.name}`, spec.claimRef ? { link: { type: 'persistentvolumeclaims', namespace: spec.claimRef.namespace, name: spec.claimRef.name } } : {});
			break;
		case 'HorizontalPodAutoscaler':
		case 'ScaledJob':
			add('Jobs', `${spec.minReplicaCount ?? 0}–${spec.maxReplicaCount ?? 100}`);
			add('Paused', isPaused(object) ? 'Yes' : undefined, { tone: 'warn' });
			break;
		case 'VerticalPodAutoscaler':
		case 'ScaledObject':
			{
				const scaled = scaledBy(object);
				const type = scaled && typeFor(types, scaled.apiVersion, scaled.kind);
				add('Target', scaled && `${scaled.kind} ${scaled.name}`, type ? { link: { type: type.key, namespace: object.metadata.namespace, name: scaled.name } } : {});
			}
			if (kind === 'VerticalPodAutoscaler') add('Mode', modeOf(object));
			else if (kind === 'ScaledObject') {
				add('Replicas', `${spec.minReplicaCount ?? 0}–${spec.maxReplicaCount ?? 100}`);
				add('Paused', isPaused(object) ? 'Yes' : undefined, { tone: 'warn' });
			} else add('Replicas', `${status.currentReplicas ?? 0} (${spec.minReplicas ?? 1}–${spec.maxReplicas})`);
			break;
		case 'Secret':
			add('Type', object.type);
			break;
		default:
			add('Phase', typeof status.phase === 'string' ? status.phase : undefined);
	}
	return facts;
}

/** Ports an object can be forwarded at: a service's own, or its containers'. */
export function portsOf(object: KubeObject): { port: number; name?: string; protocol: string }[] {
	const found = object.kind === 'Service' ? list(object.spec?.ports).map(p => ({ port: p.port, name: p.name, protocol: p.protocol ?? 'TCP' })) : containersOf(object).flatMap(c => c.ports);
	return found.filter((p, i) => found.findIndex(x => x.port === p.port && x.protocol === p.protocol) === i);
}
