import { BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent, type WebContents } from 'electron';
import fs from 'node:fs/promises';
import { K8S, NODE_POOLS, type ForwardRequest, type ListRequest, type LogRequest, type ObjectRef, type ResourceAction, type ShellRequest } from '../../shared/k8s';
import { HELM_RELEASES } from '../../shared/insights';
import { access, permissions } from './access';
import type { DataChange } from '../../shared/care';
import { capacity, room } from './capacity';
import type { RoomAsk } from '../../shared/capacity';
import { certificates } from './certificates';
import { cleanup } from './cleanup';
import { dataUsers, saveData } from './data';
import { diagnose } from './diagnose';
import { drainPlan, drainStep } from './drain';
import { autoscaling } from './autoscaling';
import { registerFilesIpc } from './files';
import { findings, usageFindings } from './findings';
import { registerForwardProfilesIpc } from './forwardProfiles';
import { gitopsOwner } from './gitops';
import { graph } from './graph';
import { helmHistory, helmRelease, helmReleases, helmRollback } from './helm';
import { registerNetpolIpc } from './netpol';
import { contents, emptyTypes, nodePools, observability } from './observability';
import { overview } from './overview';
import { revisions } from './revisions';
import { action, apply, events, exportYaml, get, list, replace } from './resources';
import type { NewResources } from '../../shared/resize';
import { setResources } from './resize';
import { search } from './search';
import { connect, connected, disconnect, namespaces, told } from './sessions';
import { closeLogs, closeShell, forwardPort, listForwards, onForwardsChanged, openLogs, openShell, resizeShell, shellInput, startForward, stopForward } from './streams';
import { stats } from './stats';
import { tools } from './tools';
import { upgradeCheck } from './upgrade';
import { usage } from './usage';
import { registerVolumesIpc } from './volumes';
import { cloudInfo } from '../clusters/cloudInfo';
import { googleUsage } from '../clusters/googleUsage';
import type { UsageRange } from '../../shared/k8s';

/** Streams a window opened; they end when its page reloads or closes. */
const owned = new WeakMap<WebContents, Set<() => void>>();

function own(contents: WebContents, close: () => void): void {
	let set = owned.get(contents);
	if (!set) {
		set = new Set();
		owned.set(contents, set);
		const closeAll = (): void => {
			for (const fn of owned.get(contents) ?? []) fn();
			owned.get(contents)?.clear();
		};
		contents.on('did-start-navigation', details => details.isMainFrame && !details.isSameDocument && closeAll());
		contents.on('destroyed', closeAll);
	}
	set.add(close);
}

const sender =
	(e: IpcMainInvokeEvent) =>
	(channel: string, payload: unknown): void => {
		if (!e.sender.isDestroyed()) e.sender.send(channel, payload);
	};

export function registerK8sIpc(): void {
	const handle = <A extends unknown[], R>(channel: string, run: (id: string, ...args: A) => Promise<R>): void => ipcMain.handle(channel, (_e, id: string, ...args) => told(id, () => run(id, ...(args as A))));

	registerFilesIpc(own);
	registerVolumesIpc(own);
	registerNetpolIpc();
	ipcMain.handle(K8S.CONNECT, (_e, id: string) => connect(id));
	ipcMain.handle(K8S.DISCONNECT, (_e, id: string) => disconnect(id));
	ipcMain.handle(K8S.CONNECTED, () => connected());
	handle(K8S.NAMESPACES, id => namespaces(id));
	handle(K8S.OVERVIEW, id => overview(id));
	handle(K8S.FINDINGS, async id => findings(id));
	handle(K8S.USAGE_FINDINGS, async id => usageFindings(id));
	handle(K8S.CLOUD, async id => cloudInfo(id));
	handle(K8S.REVISIONS, async (id, ref: ObjectRef) => revisions(id, ref));
	handle(K8S.LIST, async (id, request: ListRequest) => (request.type === NODE_POOLS ? nodePools(id) : request.type === HELM_RELEASES ? helmReleases(id, request.namespace) : list(id, request)));
	handle(K8S.GET, async (id, ref: ObjectRef) => get(id, ref));
	handle(K8S.EVENTS, async (id, ref: ObjectRef) => events(id, ref));
	handle(K8S.STATS, async (id, ref: ObjectRef) => stats(id, ref));
	handle(K8S.OBSERVABILITY, async id => observability(id));
	handle(K8S.CONTENTS, async (id, namespace: string) => contents(id, namespace));
	handle(K8S.EMPTY_TYPES, async id => emptyTypes(id));
	handle(K8S.USAGE, async (id, ref: ObjectRef) => usage(id, ref));
	handle(K8S.USAGE_HISTORY, async (id, ref: ObjectRef, range: UsageRange) => googleUsage(id, ref, range));
	handle(K8S.AUTOSCALING, async (id, ref: ObjectRef) => autoscaling(id, ref));
	handle(K8S.RESIZE, async (id, ref: ObjectRef, wanted: NewResources[], dry: boolean) => setResources(id, ref, wanted, dry));
	handle(K8S.TOOLS, async id => tools(id));
	handle(K8S.GITOPS_OWNER, async (id, ref: ObjectRef) => gitopsOwner(id, ref));
	handle(K8S.DIAGNOSE, async (id, ref: ObjectRef) => diagnose(id, ref));
	handle(K8S.GRAPH, async (id, scope: { ref?: ObjectRef; namespace?: string }) => graph(id, scope));
	handle(K8S.SEARCH, async (id, query: string, namespace: string) => search(id, query, namespace));
	handle(K8S.PERMISSIONS, async (id, type: string, namespace: string) => permissions(id, type, namespace));
	handle(K8S.ACCESS, async (id, namespace: string) => access(id, namespace));
	handle(K8S.UPGRADE, async id => upgradeCheck(id));
	handle(K8S.HELM_RELEASE, async (id, namespace: string, name: string, reveal: boolean) => helmRelease(id, namespace, name, reveal));
	handle(K8S.HELM_HISTORY, async (id, namespace: string, name: string) => helmHistory(id, namespace, name));
	handle(K8S.HELM_ROLLBACK, async (id, namespace: string, name: string, revision: number) => helmRollback(id, namespace, name, revision));
	handle(K8S.DATA_SAVE, async (id, ref: ObjectRef, changes: DataChange[]) => saveData(id, ref, changes));
	handle(K8S.DATA_USERS, async (id, ref: ObjectRef) => dataUsers(id, ref));
	handle(K8S.CERTIFICATES, async (id, namespace: string) => certificates(id, namespace));
	handle(K8S.CLEANUP, async id => cleanup(id));
	handle(K8S.REPLACE, async (id, ref: ObjectRef, yaml: string) => replace(id, ref, yaml));
	handle(K8S.APPLY, async (id, yaml: string, namespace: string) => apply(id, yaml, namespace));
	handle(K8S.EXPORT, async (id, refs: ObjectRef[]) => exportYaml(id, refs));
	handle(K8S.CAPACITY, async id => capacity(id));
	handle(K8S.ROOM, async (id, asks: RoomAsk[]) => room(id, asks));
	handle(K8S.DRAIN_PLAN, async (id, names: string[]) => drainPlan(id, names));
	handle(K8S.DRAIN_STEP, async (id, name: string) => drainStep(id, name));
	handle(K8S.ACTION, async (id, ref: ObjectRef, request: ResourceAction) => action(id, ref, request));

	ipcMain.handle(K8S.LOG_OPEN, async (e, id: string, request: LogRequest) => {
		const opened = await told(id, async () => openLogs(id, request, sender(e)));
		own(e.sender, () => closeLogs(opened.id));
		return opened;
	});
	ipcMain.handle(K8S.LOG_CLOSE, (_e, streamId: string) => closeLogs(streamId));
	ipcMain.handle(K8S.SAVE_FILE, async (e, name: string, extension: 'log' | 'yaml', text: string): Promise<boolean> => {
		const options = { defaultPath: `${name.replace(/[^\w.-]+/g, '_')}.${extension === 'yaml' ? 'yaml' : 'log'}` };
		const win = BrowserWindow.fromWebContents(e.sender);
		const { filePath } = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options));
		if (!filePath) return false;
		await fs.writeFile(filePath, text, 'utf8');
		return true;
	});

	ipcMain.handle(K8S.SHELL_OPEN, async (e, id: string, request: ShellRequest) => {
		const shellId = await told(id, async () => openShell(id, request, sender(e)));
		own(e.sender, () => closeShell(shellId));
		return shellId;
	});
	ipcMain.on(K8S.SHELL_INPUT, (_e, shellId: string, data: string) => shellInput(shellId, data));
	ipcMain.on(K8S.SHELL_RESIZE, (_e, shellId: string, cols: number, rows: number) => resizeShell(shellId, cols, rows));
	ipcMain.handle(K8S.SHELL_CLOSE, (_e, shellId: string) => closeShell(shellId));

	registerForwardProfilesIpc();
	ipcMain.handle(K8S.FORWARD_LIST, () => listForwards());
	handle(K8S.FORWARD_START, async (id, request: ForwardRequest) => startForward(id, request));
	ipcMain.handle(K8S.FORWARD_STOP, (_e, forwardId: string) => stopForward(forwardId));
	ipcMain.handle(K8S.FORWARD_OPEN, (_e, forwardId: string) => {
		const port = forwardPort(forwardId);
		if (port) return shell.openExternal(`http://localhost:${port}`);
	});
	onForwardsChanged(current => {
		for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(K8S.FORWARD_CHANGED, current);
	});
}
