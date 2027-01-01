import type { conditionsEn } from './conditions.en';

/** What objects say about their own state, by kind, condition and reason (or yes and no). */
export const conditionsDe = {
	conditions: {
		HorizontalPodAutoscaler: {
			AbleToScale: {
				yes: 'Er kann die Zahl der Pods ändern.',
				no: 'Er kann die Zahl der Pods gerade nicht ändern.',
				SucceededRescale: 'Er hat die Zahl der Pods gerade geändert.',
				ScaleDownStabilized: 'Er wartet mit dem Abbau von Pods, weil vor Kurzem noch mehr nötig waren.',
				ScaleUpStabilized: 'Er wartet mit weiteren Pods, weil vor Kurzem noch weniger gereicht haben.',
			},
			ScalingActive: {
				yes: 'Er bekommt Messwerte, mit denen er rechnen kann.',
				no: 'Er bekommt keine Messwerte und skaliert deshalb nicht.',
				ScalingDisabled: 'Er ist aus, weil das Workload auf 0 Pods steht.',
			},
			ScalingLimited: {
				yes: 'Er hätte gern eine andere Zahl an Pods, als er setzen darf.',
				no: 'Die gewünschte Zahl an Pods liegt zwischen Minimum und Maximum.',
				TooManyReplicas: 'Er hätte gern mehr Pods, als das Maximum erlaubt.',
				TooFewReplicas: 'Weniger Pods würden reichen, aber das Minimum gilt.',
				ScaleUpLimit: 'Er startet Pods schrittweise, so schnell er darf.',
				ScaleDownLimit: 'Er baut Pods schrittweise ab, so schnell er darf.',
			},
		},
		VerticalPodAutoscaler: {
			RecommendationProvided: { yes: 'Es gibt eine Empfehlung.', no: 'Es gibt noch keine Empfehlung.' },
			LowConfidence: { yes: 'Bisher gibt es wenige Messwerte, die Empfehlung ist also grob.', no: 'Es gibt genug Messwerte.' },
			NoPodsMatched: { yes: 'Er findet keine Pods zu seinem Workload.', no: 'Er findet die Pods seines Workloads.' },
			ConfigUnsupported: { yes: 'Mit diesem Ziel kann er nicht arbeiten.', no: 'Mit diesem Ziel kann er arbeiten.' },
		},
		Pod: {
			PodScheduled: { yes: 'Er hat einen Node.', no: 'Er hat noch keinen Node.', SchedulingGated: 'Er wird noch zurückgehalten und deshalb keinem Node zugeteilt.' },
			PodReadyToStartContainers: { yes: 'Netzwerk und Volumes stehen bereit.', no: 'Netzwerk und Volumes stehen nicht bereit.' },
			Initialized: { yes: 'Die Init-Container sind durch.', no: 'Die Init-Container sind noch nicht durch.' },
			ContainersReady: { yes: 'Alle Container sind bereit.', no: 'Nicht alle Container sind bereit.', PodCompleted: 'Alle Container sind fertig.' },
			Ready: { yes: 'Er bekommt Anfragen.', no: 'Er bekommt keine Anfragen, weil er nicht bereit ist.', PodCompleted: 'Er ist fertig und bekommt keine Anfragen.', unknown: 'Sein Node meldet sich nicht mehr.' },
			DisruptionTarget: { yes: 'Er wird gerade beendet, um Platz zu machen oder den Node zu leeren.', no: 'Er soll nicht beendet werden.' },
			PodResizePending: { yes: 'Seine neue Größe passt gerade nicht auf den Node.', no: 'Keine neue Größe steht aus.' },
			PodResizeInProgress: { yes: 'Seine Größe wird gerade geändert.', no: 'Seine Größe wird nicht geändert.' },
		},
		Deployment: {
			Available: { yes: 'Genug Pods sind verfügbar.', no: 'Zu wenige Pods sind verfügbar.' },
			Progressing: {
				yes: 'Der Rollout läuft.',
				NewReplicaSetAvailable: 'Der letzte Rollout ist durch.',
				DeploymentPaused: 'Rollouts sind angehalten.',
				ProgressDeadlineExceeded: 'Der Rollout hängt fest.',
				no: 'Der Rollout kommt nicht voran.',
				unknown: 'Rollouts sind angehalten.',
			},
			ReplicaFailure: { yes: 'Es lassen sich keine Pods anlegen.', no: 'Pods lassen sich anlegen.' },
		},
		ReplicaSet: {
			ReplicaFailure: { yes: 'Es lassen sich keine Pods anlegen.', no: 'Pods lassen sich anlegen.' },
		},
		Node: {
			Ready: { yes: 'Er nimmt Pods an.', no: 'Er nimmt keine Pods an.', unknown: 'Er meldet sich nicht mehr.' },
			MemoryPressure: { yes: 'Der RAM wird knapp, Pods können beendet werden.', no: 'Genug RAM frei.' },
			DiskPressure: { yes: 'Die Festplatte wird voll, Pods können beendet werden.', no: 'Genug Platz auf der Festplatte.' },
			PIDPressure: { yes: 'Es laufen zu viele Prozesse.', no: 'Nicht zu viele Prozesse.' },
			NetworkUnavailable: { yes: 'Das Netzwerk ist nicht eingerichtet.', no: 'Das Netzwerk ist eingerichtet.' },
		},
		Job: {
			Complete: { yes: 'Er ist erfolgreich durchgelaufen.', no: 'Er ist noch nicht durch.' },
			SuccessCriteriaMet: { yes: 'Genug Pods waren erfolgreich.', no: 'Noch nicht genug Pods waren erfolgreich.' },
			Failed: { yes: 'Er ist fehlgeschlagen.', BackoffLimitExceeded: 'Er ist zu oft fehlgeschlagen und wird nicht mehr versucht.', DeadlineExceeded: 'Er hat länger gebraucht als erlaubt.', no: 'Er ist nicht fehlgeschlagen.' },
			FailureTarget: { yes: 'Er gilt als fehlgeschlagen, die letzten Pods werden beendet.', no: 'Er gilt nicht als fehlgeschlagen.' },
			Suspended: { yes: 'Er ist angehalten.', no: 'Er ist nicht angehalten.' },
		},
		PersistentVolumeClaim: {
			Resizing: { yes: 'Das Volume wird gerade vergrößert.', no: 'Das Volume wird nicht vergrößert.' },
			FileSystemResizePending: { yes: 'Das Volume ist größer, das Dateisystem wächst erst beim nächsten Einbinden mit.', no: 'Das Dateisystem ist so groß wie das Volume.' },
		},
		PodDisruptionBudget: {
			DisruptionAllowed: { yes: 'Pods dürfen gerade beendet werden, etwa beim Leeren eines Nodes.', no: 'Gerade darf kein Pod beendet werden. Das Leeren eines Nodes bleibt hier hängen.' },
		},
		Certificate: {
			Ready: { yes: 'Das Zertifikat ist gültig und liegt im Secret.', no: 'Es gibt kein gültiges Zertifikat.' },
			Issuing: { yes: 'Ein neues Zertifikat wird gerade ausgestellt.', no: 'Gerade wird kein Zertifikat ausgestellt.' },
		},
		ExternalSecret: {
			Ready: { yes: 'Die Werte sind aus der Quelle übernommen.', no: 'Die Werte lassen sich nicht aus der Quelle holen.' },
		},
		ScaledObject: {
			Ready: { yes: 'Richtig eingerichtet und einsatzbereit.', no: 'Nicht einsatzbereit.' },
			Active: { yes: 'Mindestens ein Trigger verlangt gerade Pods.', no: 'Kein Trigger verlangt gerade Pods.' },
			Fallback: { yes: 'Die Quelle ist nicht erreichbar, es gilt die Ersatzzahl an Pods.', no: 'Die Quellen sind erreichbar.' },
			Paused: { yes: 'Die Skalierung ist angehalten.', no: 'Die Skalierung ist nicht angehalten.' },
			HPAActive: { yes: 'Der HPA dahinter bekommt Messwerte.', no: 'Der HPA dahinter bekommt keine Messwerte.', ScalingDisabled: 'Der HPA dahinter ruht, weil es gerade 0 Pods sind.' },
		},
		Kustomization: {
			Ready: { yes: 'Der Stand der Quelle ist im Cluster.', no: 'Der Stand der Quelle ließ sich nicht übernehmen.' },
			Healthy: { yes: 'Was dazugehört, läuft.', no: 'Nicht alles, was dazugehört, läuft.' },
			Reconciling: { yes: 'Flux arbeitet gerade daran.', no: 'Flux hat hier gerade nichts zu tun.' },
			Stalled: { yes: 'Flux kommt nicht weiter und versucht es erst nach einer Änderung wieder.', no: 'Flux kommt voran.' },
		},
		HelmRelease: {
			Ready: { yes: 'Das Release ist so installiert wie beschrieben.', no: 'Das Release ließ sich nicht installieren oder aktualisieren.' },
			Released: { yes: 'Der letzte Helm-Schritt hat geklappt.', no: 'Der letzte Helm-Schritt ist fehlgeschlagen.' },
			TestSuccess: { yes: 'Die Tests des Charts sind durchgelaufen.', no: 'Die Tests des Charts sind fehlgeschlagen.' },
			Remediated: { yes: 'Nach einem Fehler gilt wieder die frühere Version.', no: 'Die frühere Version ließ sich nicht wiederherstellen.' },
			Reconciling: { yes: 'Flux arbeitet gerade daran.', no: 'Flux hat hier gerade nichts zu tun.' },
			Stalled: { yes: 'Flux kommt nicht weiter und versucht es erst nach einer Änderung wieder.', no: 'Flux kommt voran.' },
		},
		GitRepository: {
			Ready: { yes: 'Die Quelle ist gelesen und aktuell.', no: 'Die Quelle lässt sich nicht lesen.' },
			ArtifactInStorage: { yes: 'Der Inhalt liegt für Flux bereit.', no: 'Der Inhalt liegt noch nicht bereit.' },
			FetchFailed: { yes: 'Der letzte Abruf ist fehlgeschlagen.', no: 'Der letzte Abruf hat geklappt.' },
			Reconciling: { yes: 'Flux arbeitet gerade daran.', no: 'Flux hat hier gerade nichts zu tun.' },
			Stalled: { yes: 'Flux kommt nicht weiter und versucht es erst nach einer Änderung wieder.', no: 'Flux kommt voran.' },
		},
		OCIRepository: {
			Ready: { yes: 'Die Quelle ist gelesen und aktuell.', no: 'Die Quelle lässt sich nicht lesen.' },
			ArtifactInStorage: { yes: 'Der Inhalt liegt für Flux bereit.', no: 'Der Inhalt liegt noch nicht bereit.' },
			FetchFailed: { yes: 'Der letzte Abruf ist fehlgeschlagen.', no: 'Der letzte Abruf hat geklappt.' },
			Reconciling: { yes: 'Flux arbeitet gerade daran.', no: 'Flux hat hier gerade nichts zu tun.' },
			Stalled: { yes: 'Flux kommt nicht weiter und versucht es erst nach einer Änderung wieder.', no: 'Flux kommt voran.' },
		},
		HelmRepository: {
			Ready: { yes: 'Die Quelle ist gelesen und aktuell.', no: 'Die Quelle lässt sich nicht lesen.' },
			ArtifactInStorage: { yes: 'Der Inhalt liegt für Flux bereit.', no: 'Der Inhalt liegt noch nicht bereit.' },
			FetchFailed: { yes: 'Der letzte Abruf ist fehlgeschlagen.', no: 'Der letzte Abruf hat geklappt.' },
			Reconciling: { yes: 'Flux arbeitet gerade daran.', no: 'Flux hat hier gerade nichts zu tun.' },
			Stalled: { yes: 'Flux kommt nicht weiter und versucht es erst nach einer Änderung wieder.', no: 'Flux kommt voran.' },
		},
		HelmChart: {
			Ready: { yes: 'Die Quelle ist gelesen und aktuell.', no: 'Die Quelle lässt sich nicht lesen.' },
			ArtifactInStorage: { yes: 'Der Inhalt liegt für Flux bereit.', no: 'Der Inhalt liegt noch nicht bereit.' },
			FetchFailed: { yes: 'Der letzte Abruf ist fehlgeschlagen.', no: 'Der letzte Abruf hat geklappt.' },
			Reconciling: { yes: 'Flux arbeitet gerade daran.', no: 'Flux hat hier gerade nichts zu tun.' },
			Stalled: { yes: 'Flux kommt nicht weiter und versucht es erst nach einer Änderung wieder.', no: 'Flux kommt voran.' },
		},
		Bucket: {
			Ready: { yes: 'Die Quelle ist gelesen und aktuell.', no: 'Die Quelle lässt sich nicht lesen.' },
			ArtifactInStorage: { yes: 'Der Inhalt liegt für Flux bereit.', no: 'Der Inhalt liegt noch nicht bereit.' },
			FetchFailed: { yes: 'Der letzte Abruf ist fehlgeschlagen.', no: 'Der letzte Abruf hat geklappt.' },
			Reconciling: { yes: 'Flux arbeitet gerade daran.', no: 'Flux hat hier gerade nichts zu tun.' },
			Stalled: { yes: 'Flux kommt nicht weiter und versucht es erst nach einer Änderung wieder.', no: 'Flux kommt voran.' },
		},
		ScaledJob: {
			Ready: { yes: 'Richtig eingerichtet und einsatzbereit.', no: 'Nicht einsatzbereit.' },
			Active: { yes: 'Mindestens ein Trigger verlangt gerade Jobs.', no: 'Kein Trigger verlangt gerade Jobs.' },
			Paused: { yes: 'Die Skalierung ist angehalten.', no: 'Die Skalierung ist nicht angehalten.' },
		},
	},
	conditionList: {
		fine: 'Alles in Ordnung',
		rest: '1 weiterer Punkt ist in Ordnung | {n} weitere Punkte sind in Ordnung',
		loadBalancer: { yes: 'Der Load Balancer kann ihm Anfragen schicken.', no: 'Der Load Balancer schickt ihm noch keine Anfragen.' },
		gate: { yes: 'Die Zusatzbedingung {name} ist erfüllt.', no: 'Die Zusatzbedingung {name} ist noch nicht erfüllt.' },
	},
} satisfies typeof conditionsEn;
