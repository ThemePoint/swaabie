<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Check, ChevronRight, Copy, LoaderCircle, TriangleAlert } from 'lucide-vue-next';
	import { COPILOT_TOOLS, type CopilotChatMessage, type CopilotStep } from '../../../shared/copilot';
	import CopilotCode from './CopilotCode.vue';
	import MdInline from './MdInline.vue';
	import { parseMarkdown, type Block } from './markdown';

	const props = defineProps<{ message: CopilotChatMessage }>();
	const emit = defineEmits<{ copy: [code: string] }>();
	const { t } = useI18n();

	type Piece = { type: 'blocks'; blocks: Block[] } | { type: 'step'; step: CopilotStep };
	/** Text parts parsed as Markdown, tool steps in between where they happened. */
	const pieces = computed<Piece[]>(() => props.message.parts.map(p => (p.type === 'text' ? { type: 'blocks', blocks: parseMarkdown(p.text) } : { type: 'step', step: p.step })));

	function stepLabel(step: CopilotStep): string {
		const tool = (COPILOT_TOOLS as readonly string[]).includes(step.tool) ? step.tool : 'unknown';
		const key = `copilot.steps.${tool}.${step.status === 'done' ? 'done' : 'running'}`;
		// A failed step may not have got as far as its names.
		if (step.status === 'error' && !step.args.name && !step.args.type && !step.args.cluster) return step.tool;
		const args = { cluster: '', type: '', name: '', tool: step.tool, ...step.args, n: step.count ?? 0 };
		return step.status === 'done' ? t(key, args, step.count ?? 1) : t(key, args);
	}

	const expanded = ref<Set<string>>(new Set());
	function toggleStep(id: string): void {
		const next = new Set(expanded.value);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		expanded.value = next;
	}
	const hasDetail = (step: CopilotStep): boolean => !!step.error;

	const thinking = computed(() => props.message.pending && !props.message.parts.some(p => (p.type === 'text' ? p.text.trim() : p.step.status === 'running')));
</script>

<template>
	<div v-if="message.role === 'user'" class="flex justify-end pl-8">
		<p class="rounded-lg bg-zinc-100 px-3 py-2 break-words whitespace-pre-wrap text-zinc-800" data-selectable>{{ message.text }}</p>
	</div>
	<div v-else class="space-y-2.5 leading-relaxed text-zinc-800" data-selectable>
		<template v-for="(piece, p) in pieces" :key="p">
			<div v-if="piece.type === 'step'" class="text-xs">
				<button
					type="button"
					class="group flex max-w-full items-center gap-1.5 rounded-md py-0.5 text-left"
					:class="[piece.step.status === 'error' ? 'text-rose-600' : 'text-zinc-500', hasDetail(piece.step) ? 'hover:text-zinc-800' : 'cursor-default']"
					:aria-expanded="hasDetail(piece.step) ? expanded.has(piece.step.id) : undefined"
					@click="hasDetail(piece.step) && toggleStep(piece.step.id)"
				>
					<LoaderCircle v-if="piece.step.status === 'running'" class="size-3.5 shrink-0 animate-spin" />
					<TriangleAlert v-else-if="piece.step.status === 'error'" class="size-3.5 shrink-0" />
					<Check v-else class="size-3.5 shrink-0 text-zinc-400" />
					<span class="truncate">{{ stepLabel(piece.step) }}</span>
					<ChevronRight v-if="hasDetail(piece.step)" class="size-3 shrink-0 transition-transform" :class="{ 'rotate-90': expanded.has(piece.step.id) }" />
				</button>
				<div v-if="expanded.has(piece.step.id)" class="mt-1 ml-5 space-y-1.5">
					<p v-if="piece.step.error" class="break-words text-rose-600">{{ piece.step.error }}</p>
				</div>
			</div>
			<template v-for="(block, index) in piece.type === 'blocks' ? piece.blocks : []" :key="`${p}-${index}`">
				<p v-if="block.type === 'p'" class="break-words"><MdInline :nodes="block.content" /></p>
				<component :is="`h${Math.min(6, block.level + 2)}`" v-else-if="block.type === 'heading'" class="pt-1 font-semibold text-zinc-900" :class="{ 'text-[14px]': block.level <= 2 }"><MdInline :nodes="block.content" /></component>
				<component :is="block.ordered ? 'ol' : 'ul'" v-else-if="block.type === 'list'" :start="block.ordered ? block.start : undefined" class="space-y-1 pl-4 marker:text-zinc-400" :class="block.ordered ? 'list-decimal' : 'list-disc'">
					<li v-for="(item, j) in block.items" :key="j" :style="item.depth ? { marginLeft: `${item.depth * 16}px` } : undefined"><MdInline :nodes="item.content" /></li>
				</component>
				<blockquote v-else-if="block.type === 'quote'" class="border-l-2 border-zinc-200 pl-3 text-zinc-600"><MdInline :nodes="block.content" /></blockquote>
				<hr v-else-if="block.type === 'hr'" class="border-zinc-200" />
				<div v-else-if="block.type === 'table'" class="overflow-x-auto rounded-lg border border-zinc-200">
					<table class="w-full text-xs">
						<thead class="bg-zinc-50 text-zinc-600">
							<tr>
								<th v-for="(cell, c) in block.head" :key="c" class="border-b border-zinc-200 px-2 py-1.5 font-medium whitespace-nowrap" :style="{ textAlign: block.align[c] ?? 'left' }"><MdInline :nodes="cell" /></th>
							</tr>
						</thead>
						<tbody>
							<tr v-for="(row, r) in block.rows" :key="r" class="border-t border-zinc-100 first:border-t-0">
								<td v-for="(cell, c) in row" :key="c" class="px-2 py-1 align-top" :style="{ textAlign: block.align[c] ?? 'left' }"><MdInline :nodes="cell" /></td>
							</tr>
						</tbody>
					</table>
				</div>
				<div v-else-if="block.type === 'code'" class="overflow-hidden rounded-lg border border-zinc-200">
					<div class="flex h-8 items-center gap-1 border-b border-zinc-200 bg-zinc-50 pr-1 pl-3">
						<span class="font-mono text-[11px] text-zinc-500">{{ block.language }}</span>
						<template v-if="block.complete">
							<button type="button" class="code-action ml-auto" @click="emit('copy', block.code)">
								<Copy class="size-3.5" />
								{{ t('copilot.copy') }}
							</button>
						</template>
					</div>
					<CopilotCode :text="block.code" :language="block.language" />
				</div>
			</template>
		</template>
		<p v-if="thinking" class="text-zinc-400">{{ t('copilot.thinking') }}</p>
		<p v-if="message.error" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs break-words text-rose-700">{{ t('copilot.failed', { error: message.error }) }}</p>
		<p v-if="message.ended" class="text-xs text-zinc-400">{{ t(`copilot.ended.${message.ended}`) }}</p>
		<p v-if="message.stopped" class="text-xs text-zinc-400">{{ t('copilot.stopped') }}</p>
	</div>
</template>

<style scoped>
	@reference '../../style.css';

	.code-action {
		@apply inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-xs text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900;
	}
</style>
