<script setup lang="ts">
	import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
	import { basicSetup } from 'codemirror';
	import { indentWithTab } from '@codemirror/commands';
	import { yaml } from '@codemirror/lang-yaml';
	import { HighlightStyle, indentUnit, syntaxHighlighting } from '@codemirror/language';
	import { Compartment, EditorState } from '@codemirror/state';
	import { EditorView, keymap } from '@codemirror/view';
	import { tags } from '@lezer/highlight';

	const model = defineModel<string>({ required: true });
	const props = defineProps<{ readOnly?: boolean; label: string }>();
	const emit = defineEmits<{ save: [] }>();

	const host = ref<HTMLElement | null>(null);
	let view: EditorView | null = null;
	const locked = new Compartment();
	const lock = (on: boolean | undefined) => [EditorState.readOnly.of(!!on), EditorView.editable.of(!on)];

	// Colours are CSS variables (style.css), so the editor follows light and dark mode.
	const highlighting = syntaxHighlighting(
		HighlightStyle.define([
			{ tag: [tags.definition(tags.propertyName), tags.propertyName], color: 'var(--cm-property)' },
			{ tag: [tags.string, tags.content], color: 'var(--cm-string)' },
			{ tag: [tags.keyword, tags.atom, tags.bool, tags.number], color: 'var(--cm-atom)' },
			{ tag: [tags.meta, tags.separator], color: 'var(--cm-meta)' },
			{ tag: [tags.comment, tags.lineComment], color: 'var(--cm-comment)' },
			{ tag: [tags.labelName, tags.typeName], color: 'var(--cm-type)' },
			{ tag: tags.invalid, color: 'var(--cm-invalid)' },
		]),
	);
	const theme = EditorView.theme({
		'&': { height: '100%', fontSize: '12px', backgroundColor: 'transparent' },
		'&.cm-focused': { outline: 'none' },
		'.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.55' },
		'.cm-gutters': { backgroundColor: 'transparent', borderRight: 'none', color: 'var(--color-zinc-400)' },
		'.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in oklab, var(--color-zinc-500) 8%, transparent)' },
		'.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: 'var(--cm-selection)' },
		'.cm-panels': { backgroundColor: 'var(--color-zinc-50)', color: 'var(--color-zinc-800)', borderColor: 'var(--color-zinc-200)' },
		'.cm-foldPlaceholder': { backgroundColor: 'var(--color-zinc-100)', borderColor: 'var(--color-zinc-200)', color: 'var(--color-zinc-500)' },
	});

	onMounted(() => {
		view = new EditorView({
			parent: host.value!,
			state: EditorState.create({
				doc: model.value,
				extensions: [
					highlighting,
					basicSetup,
					yaml(),
					indentUnit.of('  '),
					keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => (emit('save'), true) }, indentWithTab]),
					theme,
					locked.of(lock(props.readOnly)),
					EditorView.contentAttributes.of({ 'aria-label': props.label, spellcheck: 'false' }),
					EditorView.updateListener.of(update => {
						if (update.docChanged) model.value = update.state.doc.toString();
					}),
				],
			}),
		});
	});
	onBeforeUnmount(() => view?.destroy());
	watch(model, value => {
		if (view && value !== view.state.doc.toString()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
	});
	watch(
		() => props.readOnly,
		on => view?.dispatch({ effects: locked.reconfigure(lock(on)) }),
	);
	defineExpose({ focus: (): void => view?.focus() });
</script>

<template>
	<div ref="host" class="h-full min-h-0 overflow-hidden" data-selectable />
</template>
