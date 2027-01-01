import { useI18n } from 'vue-i18n';
import type { NoRoom } from '../../shared/capacity';

/** Why a pod finds no node, in words. */
export function useNoRoom() {
	const { t } = useI18n();
	const nameOf = (resource: string): string => ({ cpu: 'CPU', memory: t('clusterPage.memory'), pods: t('capacity.podSlots'), 'ephemeral-storage': t('capacity.disk') })[resource] ?? resource;
	return (r: NoRoom): string => t(`capacity.reasons.${r.code}`, { resource: nameOf(r.resource ?? '') });
}
