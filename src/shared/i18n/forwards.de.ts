import type { forwardsEn } from './forwards.en';

/** Texte der Profile für Port-Weiterleitungen. */
export const forwardsDe = {
	forwardProfiles: {
		title: 'Profile',
		save: 'Laufende als Profil speichern',
		saveTitle: 'Weiterleitungen als Profil speichern',
		renameTitle: 'Profil umbenennen',
		name: 'Name',
		namePlaceholder: 'z. B. Shop lokal',
		contents: 'Weiterleitungen',
		start: 'Starten',
		startRest: 'Fehlende starten',
		stop: 'Beenden',
		rename: 'Umbenennen',
		remove: 'Löschen',
		removeTitle: 'Profil „{name}“ löschen?',
		removeMessage: 'Laufende Weiterleitungen laufen weiter.',
		active: '{running} von {count} aktiv',
		started: '{n} Weiterleitung gestartet | {n} Weiterleitungen gestartet',
		nothing: 'Keine Weiterleitung gestartet',
		allRunning: 'Es laufen schon alle',
		notConnected: 'Nicht verbunden: {names}',
		stopped: 'Weiterleitungen von „{name}“ beendet',
		waiting: 'Wartet auf einen bereiten Pod',
		paletteStart: 'Weiterleitungen starten: {name}',
		paletteStop: 'Weiterleitungen beenden: {name}',
	},
} satisfies typeof forwardsEn;
