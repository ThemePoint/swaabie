import { minorOf, type UpgradeItem, type UpgradeReport, type UpgradeUse } from '../../shared/insights';
import type { KubeObject } from '../../shared/k8s';
import { pooled } from '../clusters/cloudTools';
import { helmManifests, readManifest } from './helm';
import { readKind, readMeta, refOf, type Any } from './read';
import { sessionOf, type KubeSession } from './sessions';

/** Which old API versions are still written somewhere. The objects themselves survive an upgrade; what creates them (YAML files, charts, tools) does not. */

interface Removed {
	apiVersion: string;
	/** Resource and kind. */
	kinds: [string, string][];
	/** Minor version of Kubernetes 1 without it. */
	in: number | null;
	instead: string | null;
}
const RBAC = 'rbac.authorization.k8s.io';
const FLOW = 'flowcontrol.apiserver.k8s.io';
const flow: [string, string][] = [
	['flowschemas', 'FlowSchema'],
	['prioritylevelconfigurations', 'PriorityLevelConfiguration'],
];
const workloads: [string, string][] = [
	['deployments', 'Deployment'],
	['statefulsets', 'StatefulSet'],
];
/** https://kubernetes.io/docs/reference/using-api/deprecation-guide/ */
const REMOVED: Removed[] = [
	{ apiVersion: `${FLOW}/v1beta3`, kinds: flow, in: 32, instead: `${FLOW}/v1` },
	{ apiVersion: `${FLOW}/v1beta2`, kinds: flow, in: 29, instead: `${FLOW}/v1` },
	{ apiVersion: `${FLOW}/v1beta1`, kinds: flow, in: 26, instead: `${FLOW}/v1` },
	{ apiVersion: 'storage.k8s.io/v1beta1', kinds: [['csistoragecapacities', 'CSIStorageCapacity']], in: 27, instead: 'storage.k8s.io/v1' },
	{ apiVersion: 'autoscaling/v2beta2', kinds: [['horizontalpodautoscalers', 'HorizontalPodAutoscaler']], in: 26, instead: 'autoscaling/v2' },
	{ apiVersion: 'autoscaling/v2beta1', kinds: [['horizontalpodautoscalers', 'HorizontalPodAutoscaler']], in: 25, instead: 'autoscaling/v2' },
	{ apiVersion: 'batch/v1beta1', kinds: [['cronjobs', 'CronJob']], in: 25, instead: 'batch/v1' },
	{ apiVersion: 'discovery.k8s.io/v1beta1', kinds: [['endpointslices', 'EndpointSlice']], in: 25, instead: 'discovery.k8s.io/v1' },
	{ apiVersion: 'policy/v1beta1', kinds: [['poddisruptionbudgets', 'PodDisruptionBudget']], in: 25, instead: 'policy/v1' },
	{ apiVersion: 'policy/v1beta1', kinds: [['podsecuritypolicies', 'PodSecurityPolicy']], in: 25, instead: null },
	{ apiVersion: 'node.k8s.io/v1beta1', kinds: [['runtimeclasses', 'RuntimeClass']], in: 25, instead: 'node.k8s.io/v1' },
	{
		apiVersion: 'admissionregistration.k8s.io/v1beta1',
		kinds: [
			['mutatingwebhookconfigurations', 'MutatingWebhookConfiguration'],
			['validatingwebhookconfigurations', 'ValidatingWebhookConfiguration'],
		],
		in: 22,
		instead: 'admissionregistration.k8s.io/v1',
	},
	{ apiVersion: 'apiextensions.k8s.io/v1beta1', kinds: [['customresourcedefinitions', 'CustomResourceDefinition']], in: 22, instead: 'apiextensions.k8s.io/v1' },
	{ apiVersion: 'apiregistration.k8s.io/v1beta1', kinds: [['apiservices', 'APIService']], in: 22, instead: 'apiregistration.k8s.io/v1' },
	{ apiVersion: 'certificates.k8s.io/v1beta1', kinds: [['certificatesigningrequests', 'CertificateSigningRequest']], in: 22, instead: 'certificates.k8s.io/v1' },
	{ apiVersion: 'coordination.k8s.io/v1beta1', kinds: [['leases', 'Lease']], in: 22, instead: 'coordination.k8s.io/v1' },
	{ apiVersion: 'extensions/v1beta1', kinds: [['ingresses', 'Ingress']], in: 22, instead: 'networking.k8s.io/v1' },
	{
		apiVersion: 'networking.k8s.io/v1beta1',
		kinds: [
			['ingresses', 'Ingress'],
			['ingressclasses', 'IngressClass'],
		],
		in: 22,
		instead: 'networking.k8s.io/v1',
	},
	{
		apiVersion: `${RBAC}/v1beta1`,
		kinds: [
			['roles', 'Role'],
			['rolebindings', 'RoleBinding'],
			['clusterroles', 'ClusterRole'],
			['clusterrolebindings', 'ClusterRoleBinding'],
		],
		in: 22,
		instead: `${RBAC}/v1`,
	},
	{ apiVersion: 'scheduling.k8s.io/v1beta1', kinds: [['priorityclasses', 'PriorityClass']], in: 22, instead: 'scheduling.k8s.io/v1' },
	{
		apiVersion: 'storage.k8s.io/v1beta1',
		kinds: [
			['csidrivers', 'CSIDriver'],
			['csinodes', 'CSINode'],
			['storageclasses', 'StorageClass'],
			['volumeattachments', 'VolumeAttachment'],
		],
		in: 22,
		instead: 'storage.k8s.io/v1',
	},
	{ apiVersion: 'extensions/v1beta1', kinds: [['networkpolicies', 'NetworkPolicy']], in: 16, instead: 'networking.k8s.io/v1' },
	{
		apiVersion: 'extensions/v1beta1',
		kinds: [
			['daemonsets', 'DaemonSet'],
			['deployments', 'Deployment'],
			['replicasets', 'ReplicaSet'],
		],
		in: 16,
		instead: 'apps/v1',
	},
	{ apiVersion: 'apps/v1beta2', kinds: [...workloads, ['daemonsets', 'DaemonSet'], ['replicasets', 'ReplicaSet']], in: 16, instead: 'apps/v1' },
	{ apiVersion: 'apps/v1beta1', kinds: workloads, in: 16, instead: 'apps/v1' },
];

const ruleFor = (apiVersion: string, kind: string): Removed | undefined => REMOVED.find(r => r.apiVersion === apiVersion && r.kinds.some(([, k]) => k === kind));
const versionOf = (minor: number | null): string | null => (minor === null ? null : `1.${minor}`);

class Collector {
	readonly items: Map<string, UpgradeItem> = new Map();
	item(apiVersion: string, kind: string, removedIn: string | null, instead: string | null): UpgradeItem {
		const key = `${apiVersion}/${kind}`;
		const item = this.items.get(key) ?? { apiVersion, kind, removedIn, instead, uses: [], requested: false };
		this.items.set(key, item);
		return item;
	}
	use(item: UpgradeItem, use: UpgradeUse): void {
		const same = (u: UpgradeUse): boolean => u.source === use.source && u.ref?.name === use.ref?.name && u.ref?.namespace === use.ref?.namespace;
		const known = item.uses.find(same);
		if (!known) item.uses.push(use);
		else if (!known.by.split(', ').includes(use.by)) known.by += `, ${use.by}`;
	}
}

/** The API server counts requests for what is deprecated, and knows when each goes. */
async function readMetrics(session: KubeSession): Promise<{ group: string; version: string; resource: string; removed: string }[] | null> {
	try {
		const response = await session.http.open('/metrics', { timeoutMs: 20_000, accept: 'text/plain' });
		const found: { group: string; version: string; resource: string; removed: string }[] = [];
		let rest = '';
		const line = (l: string): void => {
			if (!l.startsWith('apiserver_requested_deprecated_apis{') || l.trim().endsWith(' 0')) return;
			const label = (name: string): string => new RegExp(`[{,]${name}="([^"]*)"`).exec(l)?.[1] ?? '';
			found.push({ group: label('group'), version: label('version'), resource: label('resource'), removed: label('removed_release') });
		};
		// Compressed answers are not asked for, so the text can be read as it comes.
		for await (const chunk of response) {
			const lines = (rest + String(chunk)).split('\n');
			rest = lines.pop() ?? '';
			lines.forEach(line);
		}
		line(rest);
		return found;
	} catch {
		return null;
	}
}

export async function upgradeCheck(id: string): Promise<UpgradeReport> {
	const session = sessionOf(id);
	const version = session.found.version;
	const failures: string[] = [];
	const c = new Collector();
	let checked = 0;

	// ---- objects: who wrote them, and in which version ----
	const resources = [...new Set(REMOVED.flatMap(r => r.kinds.map(([plural]) => plural)))];
	const types = [...session.types.values()].filter(t => !t.custom && resources.includes(t.plural) && t.group !== 'extensions');
	const objects = pooled(types, 6, async type => {
		const items = await readMeta(session, type.key);
		checked += items.length;
		for (const o of items) {
			const ref = refOf(type.key, o);
			const note = (apiVersion: string, by: string): void => {
				const rule = ruleFor(apiVersion, type.kind);
				if (rule) c.use(c.item(rule.apiVersion, type.kind, versionOf(rule.in), rule.instead), { ref, by, source: 'object' });
			};
			for (const f of (o.metadata.managedFields ?? []) as Any[]) if (f.apiVersion && !f.subresource) note(f.apiVersion, f.manager ?? '?');
			try {
				const applied = JSON.parse(o.metadata.annotations?.['kubectl.kubernetes.io/last-applied-configuration'] ?? 'null') as KubeObject | null;
				if (applied?.apiVersion) note(applied.apiVersion, 'kubectl apply');
			} catch {
				// Cut off or not JSON.
			}
		}
	}).then(results => results.forEach((r, i) => r.status === 'rejected' && failures.push(`${types[i].key}: ${(r.reason as Error).message}`)));

	// ---- charts: Helm can not upgrade a release whose manifest names what is gone ----
	let releases = 0;
	const charts = helmManifests(session).then(
		list => {
			releases = list.length;
			for (const { name, namespace, manifest } of list)
				for (const o of readManifest(manifest)) {
					const rule = ruleFor(o.apiVersion ?? '', o.kind ?? '');
					if (rule) c.use(c.item(rule.apiVersion, o.kind!, versionOf(rule.in), rule.instead), { ref: { type: 'helmreleases', namespace, name }, by: o.metadata?.name ?? '', source: 'helm' });
				}
		},
		(err: Error) => void failures.push(`helm: ${err.message}`),
	);

	// ---- custom resources: versions their maker gave up ----
	const crds = readKind(session, 'customresourcedefinitions.apiextensions.k8s.io', undefined, failures).then(list => {
		for (const crd of list ?? []) {
			const versions: Any[] = crd.spec?.versions ?? [];
			const current = versions.find(v => v.storage && !v.deprecated) ?? versions.find(v => v.served && !v.deprecated);
			const old = versions.filter(v => v.served && v.deprecated && (crd.status?.storedVersions ?? []).includes(v.name));
			for (const v of old)
				c.use(c.item(`${crd.spec.group}/${v.name}`, crd.spec.names.kind, null, current ? `${crd.spec.group}/${current.name}` : null), {
					ref: refOf('customresourcedefinitions.apiextensions.k8s.io', crd),
					by: 'storedVersions',
					source: 'object',
				});
		}
	});
	const [metrics, nodes] = await Promise.all([readMetrics(session), readKind(session, 'nodes', undefined, failures), objects, charts, crds]);
	for (const m of metrics ?? []) {
		const apiVersion = m.group ? `${m.group}/${m.version}` : m.version;
		const type = [...session.types.values()].find(t => t.group === m.group && t.plural === m.resource);
		const rule = REMOVED.find(r => r.apiVersion === apiVersion && r.kinds.some(([p]) => p === m.resource));
		const kind = type?.kind ?? rule?.kinds.find(([p]) => p === m.resource)?.[1] ?? m.resource;
		// Endpoints: kept for good, only superseded.
		c.item(apiVersion, kind, m.removed || versionOf(rule?.in ?? null), rule?.instead ?? (m.resource === 'endpoints' && !m.group ? 'discovery.k8s.io/v1 EndpointSlice' : null)).requested = true;
	}
	return {
		version,
		minor: minorOf(version),
		items: [...c.items.values()].sort((a, b) => minorOf(a.removedIn ?? '1.999') - minorOf(b.removedIn ?? '1.999') || a.apiVersion.localeCompare(b.apiVersion)),
		nodes: nodes && nodes.map(n => ({ name: n.metadata.name, version: n.status?.nodeInfo?.kubeletVersion ?? '', minor: minorOf(n.status?.nodeInfo?.kubeletVersion ?? '') })),
		failures,
		checked,
		releases,
		metrics: !!metrics,
	};
}
