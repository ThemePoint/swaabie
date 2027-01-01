import { app, BrowserWindow, ipcMain, session } from 'electron';
import { IPC, type AppInfo } from '../shared/ipc';
import { registerClustersIpc } from './clusters/ipc';
import { registerK8sIpc } from './k8s/ipc';
import { extendPath } from './k8s/toolPath';
import { registerLogsIpc } from './logs/ipc';
import { registerCopilotIpc } from './copilot/ipc';
import { registerCategoriesIpc } from './categories/ipc';
import { registerEnvironmentsIpc } from './environments/ipc';
import { registerPreferencesIpc } from './preferences/ipc';
import { registerAccountsIpc } from './accounts/ipc';
import { configPath, getConfig } from './storage/configStore';
import { createMainWindow, focusMainWindow } from './window';
import log from './logger';

export async function bootstrap(): Promise<void> {
	log.info(`[app] starting ${app.getName()} ${app.getVersion()} (${process.platform}/${process.arch}, electron ${process.versions.electron})`);
	// A closed terminal (`rs` in development) breaks console output: writing to it again would fail again, endlessly.
	for (const stream of [process.stdout, process.stderr])
		stream.on('error', (err: NodeJS.ErrnoException) => {
			if (err.code === 'EPIPE') log.transports.console.level = false;
		});
	process.on('uncaughtException', err => {
		if ((err as NodeJS.ErrnoException).code === 'EPIPE') return void (log.transports.console.level = false);
		log.error('[app] uncaughtException', err);
	});
	process.on('unhandledRejection', reason => log.error('[app] unhandledRejection', reason));

	// The UI needs no device or browser permissions — deny everything except the clipboard (copying,
	// pasting into the shell), and that only for the app's own page.
	const CLIPBOARD = new Set(['clipboard-sanitized-write', 'clipboard-read']);
	const ownPage = (url: string): boolean => (MAIN_WINDOW_VITE_DEV_SERVER_URL ? url.startsWith(new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL).origin) : url.startsWith('file://'));
	session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => callback(CLIPBOARD.has(permission) && ownPage(details.requestingUrl || wc.getURL())));
	session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => CLIPBOARD.has(permission) && ownPage(origin));

	ipcMain.handle(IPC.APP_INFO, (): AppInfo => ({ name: app.getName(), version: app.getVersion(), platform: process.platform }));
	// Sign-in programs (gke-gcloud-auth-plugin, aws, kubelogin) must be found also when started from the Dock.
	extendPath();
	// Load (and if needed create/migrate/repair) config.json before anything asks for it.
	getConfig();
	log.info(`[config] using ${configPath()}`);

	registerPreferencesIpc();
	registerAccountsIpc();
	registerCategoriesIpc();
	registerEnvironmentsIpc();
	registerClustersIpc();
	registerK8sIpc();
	registerLogsIpc();
	registerCopilotIpc();

	createMainWindow();

	app.on('second-instance', () => focusMainWindow());
	app.on('activate', () => {
		if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
	});
}
