import { isSystemNamespace } from './findings';
import type { Manager, ManagerTool } from './managers';

/** Which tools look after what is in a cluster. */

/** Nothing recognisable looks after it. */
export const NO_TOOL = '-';
/** Kubernetes or the provider put it there. */
export const BY_SYSTEM = '*';

function isSystem(type: string, namespace: string | undefined, name: string): boolean {
	if (type === 'namespaces') return name === 'default' || isSystemNamespace(name);
	return isSystemNamespace(namespace) || (type === 'configmaps' && name === 'kube-root-ca.crt') || (type === 'services' && namespace === 'default' && name === 'kubernetes');
}
/** Every tool an object counts for: a chart that Pulumi installed belongs to Helm and to Pulumi. */
export function toolsOf(manager: Manager | null | undefined, type: string, namespace: string | undefined, name: string): string[] {
	if (!manager) return [isSystem(type, namespace, name) ? BY_SYSTEM : NO_TOOL];
	return manager.release && manager.tool !== 'helm' ? ['Helm', manager.label] : [manager.label];
}

export interface ToolKind {
	type: string;
	count: number;
}
export interface ToolView {
	/** As the lists name it, or `NO_TOOL`. */
	label: string;
	tool?: ManagerTool | 'kargo';
	total: number;
	kinds: ToolKind[];
	/** What belongs to the tool itself, such as the applications of Argo CD. */
	own: ToolKind[];
}
export interface ToolsReport {
	tools: ToolView[];
	none: ToolView;
	/** Kinds that may not be read. */
	unread: string[];
}
