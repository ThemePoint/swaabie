/** What objects say about their own state, by kind, condition and reason (or yes and no). */
export const conditionsEn = {
	conditions: {
		HorizontalPodAutoscaler: {
			AbleToScale: {
				yes: 'It can change the number of pods.',
				no: 'It cannot change the number of pods right now.',
				SucceededRescale: 'It has just changed the number of pods.',
				ScaleDownStabilized: 'It waits before removing pods, because more were needed a short while ago.',
				ScaleUpStabilized: 'It waits before adding pods, because fewer were enough a short while ago.',
			},
			ScalingActive: {
				yes: 'It gets readings to work with.',
				no: 'It gets no readings and therefore does not scale.',
				ScalingDisabled: 'It is off, because the workload is set to 0 pods.',
			},
			ScalingLimited: {
				yes: 'It would like a different number of pods than it may set.',
				no: 'The number of pods it wants is between minimum and maximum.',
				TooManyReplicas: 'It would like more pods than the maximum allows.',
				TooFewReplicas: 'Fewer pods would do, but the minimum holds.',
				ScaleUpLimit: 'It adds pods step by step, as fast as it is allowed to.',
				ScaleDownLimit: 'It removes pods step by step, as fast as it is allowed to.',
			},
		},
		VerticalPodAutoscaler: {
			RecommendationProvided: { yes: 'There is a recommendation.', no: 'There is no recommendation yet.' },
			LowConfidence: { yes: 'There are few readings so far, so the recommendation is rough.', no: 'There are enough readings.' },
			NoPodsMatched: { yes: 'It finds no pods for its workload.', no: 'It finds the pods of its workload.' },
			ConfigUnsupported: { yes: 'It cannot work with this target.', no: 'It can work with this target.' },
		},
		Pod: {
			PodScheduled: { yes: 'It has a node.', no: 'It has no node yet.', SchedulingGated: 'It is being held back and gets no node for now.' },
			PodReadyToStartContainers: { yes: 'Network and volumes are set up.', no: 'Network and volumes are not set up.' },
			Initialized: { yes: 'The init containers are done.', no: 'The init containers are not done yet.' },
			ContainersReady: { yes: 'All containers are ready.', no: 'Not all containers are ready.', PodCompleted: 'All containers have finished.' },
			Ready: { yes: 'It receives requests.', no: 'It receives no requests, because it is not ready.', PodCompleted: 'It has finished and receives no requests.', unknown: 'Its node does not respond any more.' },
			DisruptionTarget: { yes: 'It is being ended to make room or to drain the node.', no: 'It is not about to be ended.' },
			PodResizePending: { yes: 'Its new size does not fit on the node right now.', no: 'No new size is waiting.' },
			PodResizeInProgress: { yes: 'Its size is being changed.', no: 'Its size is not being changed.' },
		},
		Deployment: {
			Available: { yes: 'Enough pods are available.', no: 'Too few pods are available.' },
			Progressing: {
				yes: 'The rollout is under way.',
				NewReplicaSetAvailable: 'The last rollout is done.',
				DeploymentPaused: 'Rollouts are paused.',
				ProgressDeadlineExceeded: 'The rollout is stuck.',
				no: 'The rollout makes no progress.',
				unknown: 'Rollouts are paused.',
			},
			ReplicaFailure: { yes: 'Pods cannot be created.', no: 'Pods can be created.' },
		},
		ReplicaSet: {
			ReplicaFailure: { yes: 'Pods cannot be created.', no: 'Pods can be created.' },
		},
		Node: {
			Ready: { yes: 'It takes pods.', no: 'It takes no pods.', unknown: 'It does not respond any more.' },
			MemoryPressure: { yes: 'Memory is running low, pods may be ended.', no: 'Enough memory is free.' },
			DiskPressure: { yes: 'The disk is filling up, pods may be ended.', no: 'Enough room on the disk.' },
			PIDPressure: { yes: 'Too many processes are running.', no: 'Not too many processes.' },
			NetworkUnavailable: { yes: 'The network is not set up.', no: 'The network is set up.' },
		},
		Job: {
			Complete: { yes: 'It has finished successfully.', no: 'It has not finished yet.' },
			SuccessCriteriaMet: { yes: 'Enough pods succeeded.', no: 'Not enough pods have succeeded yet.' },
			Failed: { yes: 'It has failed.', BackoffLimitExceeded: 'It failed too often and is not tried again.', DeadlineExceeded: 'It took longer than allowed.', no: 'It has not failed.' },
			FailureTarget: { yes: 'It counts as failed, its last pods are being ended.', no: 'It does not count as failed.' },
			Suspended: { yes: 'It is suspended.', no: 'It is not suspended.' },
		},
		PersistentVolumeClaim: {
			Resizing: { yes: 'The volume is being enlarged.', no: 'The volume is not being enlarged.' },
			FileSystemResizePending: { yes: 'The volume is larger, the file system follows when it is mounted again.', no: 'The file system is as large as the volume.' },
		},
		PodDisruptionBudget: {
			DisruptionAllowed: { yes: 'Pods may be ended right now, for example to drain a node.', no: 'No pod may be ended right now. Draining a node gets stuck here.' },
		},
		Certificate: {
			Ready: { yes: 'The certificate is valid and in its secret.', no: 'There is no valid certificate.' },
			Issuing: { yes: 'A new certificate is being issued.', no: 'No certificate is being issued.' },
		},
		ExternalSecret: {
			Ready: { yes: 'The values were taken over from the source.', no: 'The values cannot be fetched from the source.' },
		},
		ScaledObject: {
			Ready: { yes: 'Set up correctly and ready to scale.', no: 'Not ready to scale.' },
			Active: { yes: 'At least one trigger asks for pods right now.', no: 'No trigger asks for pods right now.' },
			Fallback: { yes: 'The source cannot be reached, the fallback number of pods applies.', no: 'The sources can be reached.' },
			Paused: { yes: 'Scaling is paused.', no: 'Scaling is not paused.' },
			HPAActive: { yes: 'The HPA behind it gets readings.', no: 'The HPA behind it gets no readings.', ScalingDisabled: 'The HPA behind it rests, because there are 0 pods right now.' },
		},
		ScaledJob: {
			Ready: { yes: 'Set up correctly and ready to scale.', no: 'Not ready to scale.' },
			Active: { yes: 'At least one trigger asks for jobs right now.', no: 'No trigger asks for jobs right now.' },
			Paused: { yes: 'Scaling is paused.', no: 'Scaling is not paused.' },
		},
	},
};
