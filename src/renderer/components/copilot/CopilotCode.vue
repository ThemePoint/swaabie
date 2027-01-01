<script setup lang="ts">
	import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
	import { yaml } from '@codemirror/lang-yaml';
	import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
	import { EditorState } from '@codemirror/state';
	import { EditorView } from '@codemirror/view';
	import { tags } from '@lezer/highlight';

	/** Code of an answer: as high as its text up to a limit, to read and copy only. */
	const props = defineProps<{ text: string; language: string }>();
	const host = ref<HTMLElement | null>(null);
	let view: EditorView | null = null;

	// The colours of the YAML editor (CSS variables, so they follow light and dark mode).
	const highlighting = syntaxHighlighting(
		HighlightStyle.define([
			{ tag: [tags.definition(tags.propertyName), tags.propertyName], color: 'var(--cm-property)' },
			{ tag: [tags.string, tags.content], color: 'var(--cm-string)' },
			{ tag: [tags.keyword, tags.atom, tags.bool, tags.number], color: 'var(--cm-atom)' },
			{ tag: [tags.meta, tags.separator], color: 'var(--cm-meta)' },
			{ tag: [tags.comment, tags.lineComment], color: 'var(--cm-comment)' },
			{ tag: [tags.labelName, tags.typeName], color: 'var(--cm-type)' },
		]),
	);
	const theme = EditorView.theme({
		'&': { maxHeight: '260px', fontSize: '12px', backgroundColor: 'transparent' },
		'&.cm-focused': { outline: 'none' },
		'.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '19px', overflow: 'auto' },
		'.cm-content': { padding: '8px 0' },
		'.cm-line': { padding: '0 12px' },
	});
	const state = (): EditorState =>
		EditorState.create({
			doc: props.text,
			extensions: [highlighting, theme, EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping, ['yaml', 'yml', 'json'].includes(props.language) ? yaml() : []],
		});

	onMounted(() => (view = new EditorView({ parent: host.value!, state: state() })));
	watch(
		() => [props.text, props.language],
		() => view?.setState(state()),
	);
	onBeforeUnmount(() => view?.destroy());
</script>

<template>
	<div ref="host" data-selectable />
</template>
