import { useI18n } from 'vue-i18n';
import { BY_SYSTEM, NO_TOOL } from '../../shared/tools';
import { LABEL, MANAGER } from '../tableFilter';

/** What filters and their values are called. */
export function useFacetNames() {
	const { t } = useI18n();
	const facetName = (facet: string): string => (facet === MANAGER ? t('resources.managedBy') : facet === LABEL ? t('tableFilter.labels') : facet);
	const valueName = (facet: string, value: string): string => (facet === MANAGER && value === NO_TOOL ? t('tools.none') : facet === MANAGER && value === BY_SYSTEM ? t('tools.system') : value || t('tableFilter.empty'));
	return { facetName, valueName };
}
