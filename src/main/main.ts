import { app } from 'electron';
import started from 'electron-squirrel-startup';
import { bootstrap } from './bootstrap';
import { disconnectAll } from './k8s/sessions';
import log from './logger';
import { appIcon } from './window';
import { installAppMenu } from './menu';
import { isMac, isWindows } from './platform';

// Windows: the Squirrel installer starts the app once per install / update / uninstall step to
// create or remove shortcuts (electron-squirrel-startup does that). Such a run quits straight away.
if (started) {
	app.quit();
} else if (!app.requestSingleInstanceLock()) {
	// One instance only: a second launch focuses the running window (see bootstrap).
	log.info('[app] another instance is running; it is brought to the front instead');
	app.quit();
} else {
	// Windows groups the task bar button and notifications by this id: the one Squirrel's shortcuts carry.
	if (isWindows) app.setAppUserModelId('com.squirrel.swaabie.Swaabie');
	app.whenReady().then(() => {
		// In development the Dock shows Electron's icon; the packaged app takes it from the bundle.
		if (isMac && !app.isPackaged) app.dock?.setIcon(appIcon());
		installAppMenu();
		return bootstrap();
	});
}

// macOS apps stay open without windows (the Dock icon opens a new one, see bootstrap's `activate`).
app.on('window-all-closed', () => {
	if (!isMac) app.quit();
});

// Close log streams, shells and port forwards before quitting. That happens at once, so quitting is not held up for it.
app.on('before-quit', () => void disconnectAll());
