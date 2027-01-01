/** The tools recognised by the marks they leave on what they create. */
export type ManagerTool = 'argo' | 'flux' | 'pulumi' | 'terraform' | 'helm';

/** What looks after an object, so changes made by hand may not last. */
export interface Manager {
	/** Unset: an operator, or a tool known by its `app.kubernetes.io/managed-by` label only. */
	tool?: ManagerTool;
	label: string;
	/** The Helm release, Argo CD application, Flux object or custom resource it belongs to. */
	source?: string;
}

const LABELS: Record<ManagerTool, string> = { argo: 'Argo CD', flux: 'Flux', pulumi: 'Pulumi', terraform: 'Terraform', helm: 'Helm' };
const manager = (tool: ManagerTool, source?: string): Manager => ({ tool, label: LABELS[tool], ...(source ? { source } : {}) });

const operator = (label: string, source?: string): Manager => ({ label, ...(source ? { source } : {}) });
/** Kinds of Kubernetes itself (`v1`, `apps/v1`, `discovery.k8s.io/v1`) are the normal course, not a tool. */
const isCustom = (apiVersion: string): boolean => /^[^/]*\./.test(apiVersion) && !/^[^/]*\.k8s\.io\//.test(apiVersion);

interface Metadata {
	labels?: Record<string, string> | null;
	annotations?: Record<string, string> | null;
	ownerReferences?: { apiVersion: string; kind: string; name: string; controller?: boolean }[] | null;
	managedFields?: { manager?: string; subresource?: string; time?: string }[] | null;
}

/** Programs under which the API server notes the two: Terraform's typed resources sign as `HashiCorp`, its manifests as `Terraform`. */
function toolOfWriter(name: string): ManagerTool | null {
	if (/^pulumi/i.test(name)) return 'pulumi';
	if (/^(terraform|hashicorp|opentofu)/i.test(name)) return 'terraform';
	return null;
}

export function managerOf(object: object): Manager | null {
	const metadata: Metadata = object;
	const labels = metadata.labels ?? {};
	const annotations = metadata.annotations ?? {};
	const writers = (metadata.managedFields ?? []).filter(f => !f.subresource && f.manager);
	const wrote = (name: string): boolean => writers.some(f => f.manager === name);

	// Operators before all others: External Secrets copies the labels and annotations of its ExternalSecret,
	// Argo CD's and Helm's included, onto the Secret it writes.
	const external = writers.map(f => /^externalsecrets\.external-secrets\.io\/(.+)$/.exec(f.manager!)?.[1]).find(Boolean);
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
	if (tool) return manager(tool, release && `Helm ${release}`);
	if (release || named.toLowerCase() === 'helm') return manager('helm', release);
	return named ? { label: named } : null;
}
