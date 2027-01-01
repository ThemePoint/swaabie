import { ref } from 'vue';

/**
 * App-wide tooltips in our own style instead of the native ones. Templates keep using plain
 * `title`/`:title`; as soon as an element with one is in the page, the title moves to `data-tip`.
 * None ever stays, so the browser has nothing to show: not after a click, not for an element
 * around the hovered one, not on a disabled button.
 */

export interface Tip {
	text: string;
	anchor: DOMRect;
}

const SHOW_DELAY = 450;
/** Moving from one tooltip to the next within this time shows the next one at once, as macOS does. */
const WARM_MS = 300;

const tip = ref<Tip | null>(null);
let current: Element | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let hiddenAt = 0;

// ---- titles become tips ----
function take(el: Element): void {
	const title = el.getAttribute('title');
	// Gone by Vue's hand: our own removals are never reported (see `observe`).
	if (!title?.trim()) el.removeAttribute('data-tip');
	else el.setAttribute('data-tip', title);
	if (title !== null) el.removeAttribute('title');
	// The title was also the name of a button that shows only an icon.
	if (el.hasAttribute('data-tip-name') || (title?.trim() && !el.hasAttribute('aria-label') && !el.textContent?.trim())) {
		el.setAttribute('aria-label', title ?? '');
		el.setAttribute('data-tip-name', '');
	}
	if (el === current) {
		const text = el.getAttribute('data-tip');
		if (tip.value) tip.value = text ? { ...tip.value, text } : null;
	}
}
function takeAll(root: Element): void {
	if (root.hasAttribute('title')) take(root);
	for (const el of root.querySelectorAll('[title]')) take(el);
}
function observe(): void {
	const observer = new MutationObserver(records => {
		// Changed ones first: what is new in the page may have been changed right after, and would look bare then.
		for (const el of new Set(records.flatMap(r => (r.type === 'attributes' ? [r.target as Element] : [])))) take(el);
		for (const r of records) for (const node of r.addedNodes) if (node instanceof Element) takeAll(node);
		// Forget what was changed just now.
		observer.takeRecords();
	});
	takeAll(document.documentElement);
	observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
}

// ---- showing them ----
/** Stays away until the pointer leaves the element. */
function hide(): void {
	clearTimeout(timer);
	if (tip.value) hiddenAt = Date.now();
	tip.value = null;
}
function leave(): void {
	hide();
	current = null;
}
function enter(el: Element): void {
	current = el;
	const show = (): void => {
		const text = el.getAttribute('data-tip');
		if (current === el && el.isConnected && text) tip.value = { text, anchor: el.getBoundingClientRect() };
	};
	if (Date.now() - hiddenAt < WARM_MS) show();
	else timer = setTimeout(show, SHOW_DELAY);
}
function onPointerOver(event: PointerEvent): void {
	const el = (event.target as Element).closest?.('[data-tip]') ?? null;
	if (el === current) return;
	leave();
	if (el) enter(el);
}

let installed = false;

export function installTooltips(): void {
	if (installed) return;
	installed = true;
	observe();
	document.addEventListener('pointerover', onPointerOver, true);
	document.documentElement.addEventListener('pointerleave', leave);
	// Clicking, typing, scrolling or leaving the window hides it; the anchor may have moved or gone.
	for (const name of ['pointerdown', 'keydown', 'wheel', 'scroll'] as const) window.addEventListener(name, hide, true);
	window.addEventListener('blur', leave);
}

export function useTooltip() {
	return { tip };
}
