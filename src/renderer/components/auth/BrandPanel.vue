<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Layers, Search, ShieldCheck } from 'lucide-vue-next';
	import appLogo from '../../../../assets/logo.svg';
	import Wordmark from '../ui/Wordmark.vue';
	import { BRAND_ICONS } from '../ui/brandIcons';

	/** Where clusters run. The tools inside of them are not what this page is about. */
	const PLATFORMS = ['kubernetes', 'googlecloud', 'amazonaws', 'microsoftazure', 'digitalocean', 'redhatopenshift', 'k3s'].flatMap(slug => BRAND_ICONS.find(i => i.slug === slug) ?? []);

	const { t } = useI18n();

	const features = [
		{ icon: ShieldCheck, title: 'auth.brand.vaultTitle', body: 'auth.brand.vaultBody' },
		{ icon: Search, title: 'auth.brand.speedTitle', body: 'auth.brand.speedBody' },
		{ icon: Layers, title: 'auth.brand.organizeTitle', body: 'auth.brand.organizeBody' },
	] as const;
</script>

<template>
	<aside class="brand relative flex h-full flex-col overflow-hidden bg-zinc-950 px-12 pt-20 pb-10 text-zinc-100">
		<div class="flex items-center gap-2.5">
			<!-- The same tile as the app icon. -->
			<span class="grid size-10 place-items-center rounded-[11px] bg-[#12151a] ring-1 ring-white/10"><img :src="appLogo" alt="" class="size-9" draggable="false" /></span>
			<Wordmark class="text-[17px]" />
		</div>

		<div class="my-auto max-w-md py-10">
			<h2 class="text-[28px] leading-tight font-semibold tracking-tight whitespace-pre-line">{{ t('auth.brand.headline') }}</h2>
			<p class="mt-4 text-sm leading-relaxed text-zinc-400">{{ t('auth.brand.subtitle') }}</p>

			<ul class="mt-10 flex flex-col gap-5">
				<li v-for="feature in features" :key="feature.title" class="flex gap-3.5">
					<span class="grid size-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/5"><component :is="feature.icon" class="size-4 text-emerald-400" /></span>
					<div>
						<div class="font-medium text-zinc-100">{{ t(feature.title) }}</div>
						<div class="mt-0.5 text-zinc-400">{{ t(feature.body) }}</div>
					</div>
				</li>
			</ul>
		</div>

		<ul class="flex items-center gap-7 text-zinc-500">
			<li v-for="p in PLATFORMS" :key="p.slug" :title="p.title">
				<svg viewBox="0 0 24 24" class="size-6" fill="currentColor" role="img" :aria-label="p.title"><path :d="p.path" /></svg>
			</li>
		</ul>
	</aside>
</template>

<style scoped>
	/* Faint dot grid as texture. */
	.brand {
		background-image: radial-gradient(rgb(255 255 255 / 0.07) 1px, transparent 1px);
		background-size: 22px 22px;
	}
</style>
