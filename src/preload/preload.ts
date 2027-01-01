import type { FindingsReport, Revision, UsageFindings } from '../shared/findings';
import type { AccessReport, Diagnosis, HelmRelease, HelmRevision, Permissions, ResourceGraph, SearchResult, UpgradeReport } from '../shared/insights';
import type { CloudInfo } from '../shared/providers';
import { contextBridge, ipcRenderer } from 'electron';
import {
	IPC,
	type AppInfo,
	type Category,
	type CategoryInput,
	type ChangePasswordResult,
	type CloudProvider,
	type CloudProviderInfo,
	type Cluster,
	type ClusterInput,
	type DeleteAccountResult,
	type EnvironmentDef,
	type EnvironmentInput,
	type KubeconfigImport,
	type KubeconfigSource,
	type LogEntry,
	type OpenTab,
	type Preferences,
	type SessionState,
	type TouchIdStatus,
	type TouchIdUnlockResult,
	type UnlockResult,
	type UpdateClusterResult,
} from '../shared/ipc';
import {
	K8S,
	type ApplyResult,
	type ConnectResult,
	DrainPlan,
	DrainStep,
	ClusterObservability,
	ObjectStats,
	ResourceCount,
	ExportResult,
	type ForwardRequest,
	type KubeEvent,
	type ListRequest,
	type LogChunk,
	type LogOpened,
	type LogRequest,
	type ObjectRef,
	type ObjectUsage,
	type UsageHistory,
	type UsageRange,
	type ObjectResult,
	type Overview,
	type PortForwardInfo,
	type ResourceAction,
	type ResourceTable,
	type ShellEvent,
	type ShellRequest,
} from '../shared/k8s';
import type { CopilotChatSnapshot, CopilotChatSummary, CopilotContext, CopilotEvent, CopilotProvider, CopilotSettingsPatch, CopilotSettingsView, CopilotTestResult } from '../shared/copilot';

const call = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>;

/** Subscribes to messages from main; returns how to stop. */
function on<T>(channel: string, listener: (payload: T) => void): () => void {
	const handler = (_e: unknown, payload: T): void => listener(payload);
	ipcRenderer.on(channel, handler);
	return () => void ipcRenderer.removeListener(channel, handler);
}

/** Everything the window can ask for. Nothing else of Electron or Node is reachable from it. */
const api = {
	app: {
		reload: () => call<void>(IPC.RELOAD),
		/** The page did not want to be reloaded (see useUnsaved). */
		onReloadBlocked: (listener: () => void) => on<void>(IPC.RELOAD_BLOCKED, listener),
		platform: process.platform as string,
		info: () => call<AppInfo>(IPC.APP_INFO),
	},
	session: {
		state: () => call<SessionState>(IPC.SESSION_STATE),
		createLocalAccount: (name: string, password: string) => call<SessionState>(IPC.ACCOUNT_CREATE_LOCAL, name, password),
		renameAccount: (name: string) => call<SessionState>(IPC.ACCOUNT_RENAME, name),
		deleteAccount: (password: string) => call<DeleteAccountResult>(IPC.ACCOUNT_DELETE, password),
		unlock: (accountId: string, password: string) => call<UnlockResult>(IPC.VAULT_UNLOCK, accountId, password),
		lock: () => call<SessionState>(IPC.VAULT_LOCK),
		changePassword: (current: string, next: string) => call<ChangePasswordResult>(IPC.VAULT_CHANGE_PASSWORD, current, next),
		onLocked: (listener: () => void) => on<void>(IPC.SESSION_LOCKED, listener),
		touchId: {
			status: (accountId: string | null) => call<TouchIdStatus>(IPC.TOUCHID_STATUS, accountId),
			enable: (password: string, reason: string) => call<ChangePasswordResult | TouchIdUnlockResult>(IPC.TOUCHID_ENABLE, password, reason),
			disable: () => call<void>(IPC.TOUCHID_DISABLE),
			unlock: (accountId: string, reason: string) => call<TouchIdUnlockResult>(IPC.TOUCHID_UNLOCK, accountId, reason),
		},
	},
	preferences: {
		get: () => call<Preferences>(IPC.PREFERENCES_GET),
		update: (patch: Partial<Preferences>) => call<Preferences>(IPC.PREFERENCES_UPDATE, patch),
	},
	categories: {
		list: () => call<Category[]>(IPC.CATEGORIES_LIST),
		create: (input: CategoryInput) => call<Category[]>(IPC.CATEGORY_CREATE, input),
		update: (id: string, patch: Partial<CategoryInput>) => call<Category[]>(IPC.CATEGORY_UPDATE, id, patch),
		remove: (id: string) => call<Category[]>(IPC.CATEGORY_DELETE, id),
		reorder: (ids: string[]) => call<Category[]>(IPC.CATEGORIES_REORDER, ids),
	},
	environments: {
		list: () => call<EnvironmentDef[]>(IPC.ENVIRONMENTS_LIST),
		create: (input: EnvironmentInput) => call<EnvironmentDef[]>(IPC.ENVIRONMENT_CREATE, input),
		update: (id: string, patch: Partial<EnvironmentInput>) => call<EnvironmentDef[]>(IPC.ENVIRONMENT_UPDATE, id, patch),
		remove: (id: string) => call<EnvironmentDef[]>(IPC.ENVIRONMENT_DELETE, id),
		reorder: (ids: string[]) => call<EnvironmentDef[]>(IPC.ENVIRONMENTS_REORDER, ids),
	},
	logs: {
		list: () => call<LogEntry[]>(IPC.LOGS_LIST),
		onEntry: (listener: (entry: LogEntry) => void) => on<LogEntry>(IPC.LOGS_ENTRY, listener),
		write: (level: 'error' | 'warn' | 'info', text: string): void => ipcRenderer.send(IPC.LOGS_WRITE, level, text),
		openFile: () => call<void>(IPC.LOGS_OPEN_FILE),
	},
	tabs: {
		get: () => call<OpenTab[]>(IPC.TABS_GET),
		save: (tabs: OpenTab[]) => call<void>(IPC.TABS_SAVE, tabs),
	},
	clusters: {
		list: () => call<Cluster[]>(IPC.CLUSTERS_LIST),
		create: (input: ClusterInput) => call<Cluster>(IPC.CLUSTER_CREATE, input),
		update: (id: string, input: ClusterInput) => call<UpdateClusterResult>(IPC.CLUSTER_UPDATE, id, input),
		remove: (id: string) => call<Cluster[]>(IPC.CLUSTER_DELETE, id),
	},
	kubeconfig: {
		detect: () => call<KubeconfigSource[]>(IPC.KUBECONFIG_DETECT),
		pick: () => call<KubeconfigSource | null>(IPC.KUBECONFIG_PICK),
		parse: (content: string) => call<KubeconfigSource>(IPC.KUBECONFIG_PARSE, content),
		import: (request: KubeconfigImport) => call<Cluster[]>(IPC.KUBECONFIG_IMPORT, request),
	},
	cloud: {
		providers: () => call<CloudProviderInfo[]>(IPC.CLOUD_PROVIDERS),
		awsProfiles: () => call<string[]>(IPC.CLOUD_AWS_PROFILES),
		discover: (provider: CloudProvider, profile?: string) => call<KubeconfigSource>(IPC.CLOUD_DISCOVER, provider, profile),
	},
	copilot: {
		/** Settings without keys: only whether one is stored per provider. */
		settings: () => call<CopilotSettingsView>(IPC.COPILOT_SETTINGS_GET),
		updateSettings: (patch: CopilotSettingsPatch) => call<CopilotSettingsView>(IPC.COPILOT_SETTINGS_UPDATE, patch),
		/** Stores the key in the vault; it is never sent back. */
		setKey: (provider: CopilotProvider, key: string) => call<CopilotSettingsView>(IPC.COPILOT_KEY_SET, provider, key),
		removeKey: (provider: CopilotProvider) => call<CopilotSettingsView>(IPC.COPILOT_KEY_REMOVE, provider),
		/** `key`: test a typed key before saving it; omitted: the saved one. */
		test: (provider: CopilotProvider, model: string, baseUrl: string, key?: string) => call<CopilotTestResult>(IPC.COPILOT_TEST, provider, model, baseUrl, key),
		/** Starts an answer (a new id starts a conversation); it arrives through onEvent. */
		send: (chatId: string, text: string, context: CopilotContext) => call<CopilotChatSummary>(IPC.COPILOT_SEND, chatId, text, context),
		stop: (chatId: string) => call<void>(IPC.COPILOT_STOP, chatId),
		/** Saved conversations, newest first. */
		chats: () => call<CopilotChatSummary[]>(IPC.COPILOT_CHATS_LIST),
		loadChat: (chatId: string) => call<CopilotChatSnapshot | null>(IPC.COPILOT_CHAT_LOAD, chatId),
		renameChat: (chatId: string, title: string) => call<void>(IPC.COPILOT_CHAT_RENAME, chatId, title),
		deleteChat: (chatId: string) => call<void>(IPC.COPILOT_CHAT_DELETE, chatId),
		onEvent: (listener: (event: CopilotEvent) => void) => on<CopilotEvent>(IPC.COPILOT_EVENT, listener),
	},
	k8s: {
		connect: (id: string) => call<ConnectResult>(K8S.CONNECT, id),
		connected: () => call<Record<string, ConnectResult>>(K8S.CONNECTED),
		disconnect: (id: string) => call<void>(K8S.DISCONNECT, id),
		namespaces: (id: string) => call<string[]>(K8S.NAMESPACES, id),
		overview: (id: string) => call<Overview>(K8S.OVERVIEW, id),
		findings: (id: string) => call<FindingsReport>(K8S.FINDINGS, id),
		usageFindings: (id: string) => call<UsageFindings>(K8S.USAGE_FINDINGS, id),
		/** The cloud the cluster runs on; null when it is not known. */
		cloud: (id: string) => call<CloudInfo | null>(K8S.CLOUD, id),
		revisions: (id: string, ref: ObjectRef) => call<Revision[]>(K8S.REVISIONS, id, ref),
		list: (id: string, request: ListRequest) => call<ResourceTable>(K8S.LIST, id, request),
		get: (id: string, ref: ObjectRef) => call<ObjectResult>(K8S.GET, id, ref),
		events: (id: string, ref: ObjectRef) => call<KubeEvent[]>(K8S.EVENTS, id, ref),
		stats: (id: string, ref: ObjectRef) => call<ObjectStats | null>(K8S.STATS, id, ref),
		observability: (id: string) => call<ClusterObservability>(K8S.OBSERVABILITY, id),
		contents: (id: string, namespace: string) => call<ResourceCount[]>(K8S.CONTENTS, id, namespace),
		emptyTypes: (id: string) => call<string[]>(K8S.EMPTY_TYPES, id),
		usage: (id: string, ref: ObjectRef) => call<ObjectUsage | null>(K8S.USAGE, id, ref),
		/** From the cloud the cluster runs on; null where there is none. */
		usageHistory: (id: string, ref: ObjectRef, range: UsageRange) => call<UsageHistory | null>(K8S.USAGE_HISTORY, id, ref, range),
		/** Why something does not run; null when nothing is wrong. */
		diagnose: (id: string, ref: ObjectRef) => call<Diagnosis | null>(K8S.DIAGNOSE, id, ref),
		graph: (id: string, scope: { ref?: ObjectRef; namespace?: string }) => call<ResourceGraph>(K8S.GRAPH, id, scope),
		search: (id: string, query: string, namespace: string) => call<SearchResult>(K8S.SEARCH, id, query, namespace),
		permissions: (id: string, type: string, namespace: string) => call<Permissions>(K8S.PERMISSIONS, id, type, namespace),
		access: (id: string, namespace: string) => call<AccessReport>(K8S.ACCESS, id, namespace),
		upgradeCheck: (id: string) => call<UpgradeReport>(K8S.UPGRADE, id),
		/** `reveal`: with the values that look like passwords. */
		helmRelease: (id: string, namespace: string, name: string, reveal: boolean) => call<HelmRelease>(K8S.HELM_RELEASE, id, namespace, name, reveal),
		helmHistory: (id: string, namespace: string, name: string) => call<HelmRevision[]>(K8S.HELM_HISTORY, id, namespace, name),
		helmRollback: (id: string, namespace: string, name: string, revision: number) => call<void>(K8S.HELM_ROLLBACK, id, namespace, name, revision),
		replace: (id: string, ref: ObjectRef, yaml: string) => call<ObjectResult>(K8S.REPLACE, id, ref, yaml),
		apply: (id: string, yaml: string, namespace: string) => call<ApplyResult>(K8S.APPLY, id, yaml, namespace),
		action: (id: string, ref: ObjectRef, action: ResourceAction) => call<ObjectRef | null>(K8S.ACTION, id, ref, action),
		drainPlan: (id: string, nodes: string[]) => call<DrainPlan>(K8S.DRAIN_PLAN, id, nodes),
		drainStep: (id: string, node: string) => call<DrainStep>(K8S.DRAIN_STEP, id, node),
		openLogs: (id: string, request: LogRequest) => call<LogOpened>(K8S.LOG_OPEN, id, request),
		closeLogs: (streamId: string) => call<void>(K8S.LOG_CLOSE, streamId),
		exportYaml: (id: string, refs: ObjectRef[]) => call<ExportResult>(K8S.EXPORT, id, refs),
		saveFile: (name: string, extension: 'log' | 'yaml', text: string) => call<boolean>(K8S.SAVE_FILE, name, extension, text),
		onLogs: (listener: (chunk: LogChunk) => void) => on<LogChunk>(K8S.LOG_DATA, listener),
		openShell: (id: string, request: ShellRequest) => call<string>(K8S.SHELL_OPEN, id, request),
		shellInput: (shellId: string, data: string): void => ipcRenderer.send(K8S.SHELL_INPUT, shellId, data),
		resizeShell: (shellId: string, cols: number, rows: number): void => ipcRenderer.send(K8S.SHELL_RESIZE, shellId, cols, rows),
		closeShell: (shellId: string) => call<void>(K8S.SHELL_CLOSE, shellId),
		onShell: (listener: (event: ShellEvent) => void) => on<ShellEvent>(K8S.SHELL_DATA, listener),
		forwards: () => call<PortForwardInfo[]>(K8S.FORWARD_LIST),
		startForward: (id: string, request: ForwardRequest) => call<PortForwardInfo>(K8S.FORWARD_START, id, request),
		stopForward: (forwardId: string) => call<void>(K8S.FORWARD_STOP, forwardId),
		openForward: (forwardId: string) => call<void>(K8S.FORWARD_OPEN, forwardId),
		onForwards: (listener: (list: PortForwardInfo[]) => void) => on<PortForwardInfo[]>(K8S.FORWARD_CHANGED, listener),
	},
};

export type Api = typeof api;
contextBridge.exposeInMainWorld('api', api);
