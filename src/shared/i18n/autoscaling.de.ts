import type { autoscalingEn } from './autoscaling.en';

/** Horizontal and vertical autoscalers. */
export const autoscalingDe = {
	autoscaling: {
		and: ' und ',
		collision: 'HPA und VPA reagieren hier beide auf {resources} und arbeiten gegeneinander. Stell den HPA auf einen anderen Wert um oder den VPA auf Off, dann empfiehlt er nur.',
		advice: 'Empfehlung',
		advised: 'Empfohlen',
		verdict: 'Bewertung',
		range: 'Passt von {from} bis {to}',
		noAdvice: 'Noch keine Empfehlung. Der VPA muss dafür erst eine Weile messen.',
		mode: {
			Off: 'empfiehlt nur',
			Initial: 'gilt für neue Pods',
			Recreate: 'startet Pods dafür neu',
			Auto: 'startet Pods dafür neu',
			InPlaceOrRecreate: 'passt laufende Pods an, notfalls mit Neustart',
			InPlace: 'passt laufende Pods an',
		},
		scaledBy: 'Skaliert von',
		keda: { title: 'Trigger', active: 'aktiv', idle: 'ruht', failing: 'nicht lesbar', failingHint: '{n}-mal in Folge nicht lesbar', paused: 'angehalten' },
		verdicts: { none: 'kein Request', low: 'zu niedrig', high: 'mehr als nötig', fits: 'passt' },
		triggers: {
			title: 'Auslöser der Skalierungen',
			none: 'In der letzten Stunde hat kein Autoscaler eingegriffen. Ältere Gründe bewahrt Kubernetes nicht auf.',
			above: 'HPA auf {size} Pods: {metric} über dem Ziel',
			below: 'HPA auf {size} Pods: alle Werte unter dem Ziel',
			min: 'HPA auf {size} Pods: Es waren weniger als das Minimum',
			max: 'HPA auf {size} Pods: Es waren mehr als das Maximum',
			evicted: 'VPA hat {pod} mit neuer Größe neu gestartet',
			resized: 'VPA hat {pod} im laufenden Betrieb angepasst',
			started: 'KEDA hat die Pods gestartet, von {from} auf {size}',
			startedBy: 'KEDA hat die Pods gestartet, von {from} auf {size}: {metric}',
			stopped: 'KEDA hat die Pods gestoppt, von {from} auf {size}: Kein Trigger verlangt welche',
		},
	},
} satisfies typeof autoscalingEn;
