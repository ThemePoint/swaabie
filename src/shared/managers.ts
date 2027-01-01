/** The tools recognised by the marks they leave on what they create. */
export type ManagerTool = 'argo' | 'flux' | 'pulumi' | 'terraform' | 'helm';

/** What looks after an object, so changes made by hand may not last. */
export interface Manager {
	/** Unset: an operator, or a tool known by its `app.kubernetes.io/managed-by` label only. */
	tool?: ManagerTool;
	label: string;
	/** The Helm release, Argo CD application, Flux object or custom resource it belongs to. */
	source?: string;
	/** The Helm release behind it, also when Pulumi or Terraform installed that. */
	release?: { namespace?: string; name: string };
}

const LABELS: Record<ManagerTool, string> = { argo: 'Argo CD', flux: 'Flux', pulumi: 'Pulumi', terraform: 'Terraform', helm: 'Helm' };
const manager = (tool: ManagerTool, source?: string): Manager => ({ tool, label: LABELS[tool], ...(source ? { source } : {}) });

const operator = (label: string, source?: string): Manager => ({ label, ...(source ? { source } : {}) });
/** Kinds of Kubernetes itself (`v1`, `apps/v1`, `discovery.k8s.io/v1`) are the normal course, not a tool. */
export const isCustom = (apiVersion: string): boolean => /^[^/]*\./.test(apiVersion) && !/^[^/]*\.k8s\.io\//.test(apiVersion);

interface Metadata {
	labels?: Record<string, string> | null;
	annotations?: Record<string, string> | null;
	ownerReferences?: { apiVersion: string; kind: string; name: string; controller?: boolean }[] | null;
	managedFields?: { manager?: string; subresource?: string; time?: string; fieldsV1?: Record<string, Record<string, unknown>> }[] | null;
}

/** Programs under which the API server notes the two: Terraform's typed resources sign as `HashiCorp`, its manifests as `Terraform`. */
function toolOfWriter(name: string): ManagerTool | null {
	if (/^pulumi/i.test(name)) return 'pulumi';
	if (/^(terraform|hashicorp|opentofu)/i.test(name)) return 'terraform';
	return null;
}

const EXTERNAL_SECRETS = /^externalsecrets\.external-secrets\.io\/(.+)$/;

/** The operator that fills a Secret or ConfigMap by itself and puts back whatever is changed by hand. */
export interface DataSource {
	label: string;
	/** The object the values are described in. */
	kind?: string;
	group?: string;
	name?: string;
	/** Only these keys are its own; unset: all of them. */
	keys?: string[];
}
export function dataSourceOf(object: object): DataSource | null {
	const metadata: Metadata = object;
	const owner = (metadata.ownerReferences ?? []).find(o => o.controller && isCustom(o.apiVersion));
	const writer = (metadata.managedFields ?? []).find(f => EXTERNAL_SECRETS.test(f.manager ?? ''));
	const external = EXTERNAL_SECRETS.exec(writer?.manager ?? '')?.[1];
	if (external || metadata.labels?.['reconcile.external-secrets.io/managed'] === 'true') {
		// It may also only add its keys to a Secret of somebody else (creation policy `Merge`).
		const own = writer?.fieldsV1?.['f:data'];
		const keys = !owner && own ? Object.keys(own).flatMap(k => (k.startsWith('f:') ? [k.slice(2)] : [])) : undefined;
		const name = external ?? owner?.name;
		return { label: 'External Secrets', kind: 'ExternalSecret', group: 'external-secrets.io', ...(name ? { name } : {}), ...(keys ? { keys } : {}) };
	}
	const certificate = metadata.annotations?.['cert-manager.io/certificate-name'];
	if (certificate) return { label: 'cert-manager', kind: 'Certificate', group: 'cert-manager.io', name: certificate };
	if (metadata.labels?.['secrets-store.csi.k8s.io/managed'] === 'true') return { label: 'Secrets Store CSI Driver' };
	return owner ? { label: owner.kind, kind: owner.kind, group: owner.apiVersion.split('/')[0], name: owner.name } : null;
}
export const isSourced = (source: DataSource | null, key: string): boolean => !!source && (!source.keys || source.keys.includes(key));

export function managerOf(object: object): Manager | null {
	const metadata: Metadata = object;
	const labels = metadata.labels ?? {};
	const annotations = metadata.annotations ?? {};
	const writers = (metadata.managedFields ?? []).filter(f => !f.subresource && f.manager);
	const wrote = (name: string): boolean => writers.some(f => f.manager === name);

	// Operators before all others: External Secrets copies the labels and annotations of its ExternalSecret,
	// Argo CD's and Helm's included, onto the Secret it writes.
	const external = writers.map(f => EXTERNAL_SECRETS.exec(f.manager!)?.[1]).find(Boolean);
	if (external || labels['reconcile.external-secrets.io/managed'] === 'true') return operator('External Secrets', external);
	const certificate = annotations['cert-manager.io/certificate-name'];
	if (certificate) return operator('cert-manager', certificate);
	const owner = (metadata.ownerReferences ?? []).find(o => o.controller && isCustom(o.apiVersion));
	if (owner) return operator(owner.kind, owner.name);

	// GitOps next: it may render Helm charts, whose marks are then there as well.
	const tracking = annotations['argocd.argoproj.io/tracking-id']?.split(':')[0];
	if (tracking || labels['argocd.argoproj.io/instance'] || wrote('argocd-controller')) return manager('argo', tracking || labels['argocd.argoproj.io/instance'] || labels['app.kubernetes.io/instance']);
	for (const kind of ['kustomize', 'helm']) {
		const name = labels[`${kind}.toolkit.fluxcd.io/name`];
		if (name) return manager('flux', [labels[`${kind}.toolkit.fluxcd.io/namespace`], name].filter(Boolean).join('/'));
	}

	// Charts installed by Pulumi or Terraform carry the release of Helm and the writer of the tool.
	// The secret in which Helm keeps a release names it in a label instead.
	const release = annotations['meta.helm.sh/release-name'] ?? (labels.owner === 'helm' ? labels.name : undefined);
	const named = labels['app.kubernetes.io/managed-by'] ?? '';
	// An object that moved from one tool to the other belongs to the one that wrote last.
	const writer = writers
		.filter(f => toolOfWriter(f.manager!))
		.sort((a, b) => (b.time ?? '').localeCompare(a.time ?? ''))
		.map(f => toolOfWriter(f.manager!)!)[0];
	const tool = writer ?? toolOfWriter(named);
	const namespace = annotations['meta.helm.sh/release-namespace'];
	const chart = release ? { release: { name: release, ...(namespace ? { namespace } : {}) } } : {};
	if (tool) return { ...manager(tool, release && `Helm ${release}`), ...chart };
	if (release || named.toLowerCase() === 'helm') return { ...manager('helm', release), ...chart };
	return named ? { label: named } : null;
}
