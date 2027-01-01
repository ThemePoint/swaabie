import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';

const config: ForgeConfig = {
	packagerConfig: {
		asar: true,
		name: 'Swaabie',
		executableName: 'Swaabie',
		appBundleId: 'de.themepoint.swaabie',
		appCopyright: 'ThemePoint',
		// Windows: shown in the file properties and the task manager.
		win32metadata: { CompanyName: 'ThemePoint', ProductName: 'Swaabie', FileDescription: 'Swaabie' },
		// App icon (.icns on macOS, .ico on Windows; rendered by scripts/build-icons.mjs). The PNG goes
		// along as a resource: Windows and Linux windows use it in the task bar.
		icon: 'assets/icon',
		extraResource: ['assets/icon.png'],
		// Ad-hoc signing for local builds: without it the bundle keeps Electron's original signature, which
		// no longer matches once fuses/asar modify it, and Gatekeeper reports "damaged".
		// Replace with Developer ID signing + notarization once there is a release pipeline.
		osxSign: { identity: '-', identityValidation: false, optionsForFile: () => ({ hardenedRuntime: false }) },
	},
	rebuildConfig: {},
	// macOS: dmg and zip. Windows: Squirrel installer (Setup.exe, per user, no admin rights) and a zip.
	// Linux: deb, rpm and a zip to unpack anywhere. Each is built on its own system (see README).
	makers: [
		new MakerSquirrel({ name: 'swaabie', authors: 'ThemePoint', description: 'Desktop-Tool zum Verwalten mehrerer Kubernetes-Cluster', setupIcon: 'assets/icon.ico', setupExe: 'Swaabie-Setup.exe' }),
		new MakerZIP({}, ['darwin', 'win32', 'linux']),
		new MakerDMG({}, ['darwin']),
		new MakerDeb({ options: { name: 'swaabie', productName: 'Swaabie', genericName: 'Kubernetes Client', maintainer: 'ThemePoint', icon: 'assets/icon.png', categories: ['Development'], section: 'admin' } }),
		new MakerRpm({ options: { name: 'swaabie', productName: 'Swaabie', genericName: 'Kubernetes Client', icon: 'assets/icon.png', categories: ['Development'], license: 'Proprietary' } }),
	],
	plugins: [
		new AutoUnpackNativesPlugin({}),
		new VitePlugin({
			build: [
				{ entry: 'src/main/main.ts', config: 'vite.main.config.ts', target: 'main' },
				{ entry: 'src/preload/preload.ts', config: 'vite.preload.config.ts', target: 'preload' },
			],
			renderer: [{ name: 'main_window', config: 'vite.renderer.config.ts' }],
		}),
		// Fuses toggle Electron features at package time, before code signing.
		new FusesPlugin({
			version: FuseVersion.V1,
			[FuseV1Options.RunAsNode]: false,
			[FuseV1Options.EnableCookieEncryption]: true,
			[FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
			[FuseV1Options.EnableNodeCliInspectArguments]: false,
			[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
			[FuseV1Options.OnlyLoadAppFromAsar]: true,
		}),
	],
};

export default config;
