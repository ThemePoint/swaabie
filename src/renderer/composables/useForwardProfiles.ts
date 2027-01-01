import { computed, ref, watch } from 'vue';
import { isForwardOf, type ForwardProfile, type ForwardProfileInput } from '../../shared/forwards';
import { cleanError } from '../errors';
import i18n from '../i18n';
import { useClusters } from './useClusters';
import { useSession } from './useSession';
import { showToast } from './useToast';

/** Sets of port forwards that start and stop together, across clusters. */
const stored = ref<ForwardProfile[]>([]);
const busy = ref<Set<string>>(new Set());
const { clusters, clusterById, forwards } = useClusters();
const { phase } = useSession();

// A deleted cluster takes its forwards out of the profiles.
watch(
	[phase, (): number => clusters.value.length],
	async () => {
		if (phase.value !== 'unlocked') return void (stored.value = []);
		try {
			const list = await window.api.k8s.forwardProfiles();
			if (phase.value === 'unlocked') stored.value = list;
		} catch (err) {
			showToast(cleanError(err), 'error', 4000);
		}
	},
	{ immediate: true },
);

const profiles = computed(() => [...stored.value].sort((a, b) => a.name.localeCompare(b.name)));
const runningOf = (profile: ForwardProfile): number => profile.forwards.filter(f => forwards.value.some(x => isForwardOf(x, f))).length;
const clusterNamesOf = (profile: ForwardProfile): string => [...new Set(profile.forwards.map(f => clusterById(f.clusterId)?.name ?? ''))].filter(Boolean).join(', ');

async function save(input: ForwardProfileInput): Promise<void> {
	// Plain copies: Vue's proxies cannot be sent to the main process.
	stored.value = await window.api.k8s.saveForwardProfile(JSON.parse(JSON.stringify(input)) as ForwardProfileInput);
}
async function remove(id: string): Promise<void> {
	stored.value = await window.api.k8s.deleteForwardProfile(id);
}

async function start(profile: ForwardProfile): Promise<void> {
	if (busy.value.has(profile.id)) return;
	const { t } = i18n.global;
	busy.value = new Set(busy.value).add(profile.id);
	try {
		const { started, running, notConnected, failed } = await window.api.k8s.startForwardProfile(profile.id);
		const all = !started && running > 0 && !notConnected.length && !failed.length;
		const parts = [started ? t('forwardProfiles.started', started) : t(all ? 'forwardProfiles.allRunning' : 'forwardProfiles.nothing')];
		if (notConnected.length) parts.push(t('forwardProfiles.notConnected', { names: notConnected.map(id => clusterById(id)?.name ?? id).join(', ') }));
		for (const f of failed) parts.push(`${f.name}: ${f.message}`);
		const problem = notConnected.length > 0 || failed.length > 0;
		showToast(parts.join(' · '), problem ? 'error' : 'success', problem ? 8000 : 3000);
	} catch (err) {
		showToast(cleanError(err), 'error', 5000);
	} finally {
		const rest = new Set(busy.value);
		rest.delete(profile.id);
		busy.value = rest;
	}
}
async function stop(profile: ForwardProfile): Promise<void> {
	try {
		await window.api.k8s.stopForwardProfile(profile.id);
		showToast(i18n.global.t('forwardProfiles.stopped', { name: profile.name }));
	} catch (err) {
		showToast(cleanError(err), 'error', 5000);
	}
}

export function useForwardProfiles() {
	return { profiles, busy, runningOf, clusterNamesOf, save, remove, start, stop };
}
