import { computed, ref, watch } from 'vue';
import type { Cluster } from '../../shared/ipc';
import { applyCopilotEvent, isConfigured, modelOf, type CopilotChatMessage, type CopilotChatSummary, type CopilotContext, type CopilotEvent, type CopilotSettingsView } from '../../shared/copilot';
import i18n from '../i18n';
import { cleanError } from '../errors';
import { useClusters } from './useClusters';
import { useConfirm } from './useConfirm';
import { useSession } from './useSession';
import { useTabs, type Tab } from './useTabs';

/**
 * Copilot side card. The model runs in main (which holds the API key, the conversations and the only
 * way to the clusters); this shows one conversation and sends questions with what the window shows.
 *
 * Switching conversations never stops an answer: it goes on in main, which keeps that conversation
 * up to date, and opening it again loads main's copy (events it already covers are skipped by `seq`).
 */
const OPEN_KEY = 'swaabie.copilot.open';
const WIDTH_KEY = 'swaabie.panelWidth.copilot';
export const COPILOT_MIN_WIDTH = 320;
const DEFAULT_WIDTH = 380;

const open = ref<boolean>(localStorage.getItem(OPEN_KEY) === '1');
watch(open, value => localStorage.setItem(OPEN_KEY, value ? '1' : '0'));

const savedWidth = Number(localStorage.getItem(WIDTH_KEY));
const width = ref<number>(Number.isFinite(savedWidth) && savedWidth >= COPILOT_MIN_WIDTH ? savedWidth : DEFAULT_WIDTH);

const messages = ref<CopilotChatMessage[]>([]);
const draft = ref<string>('');
/** Bumped to ask the composer to take focus (opening, a suggestion that fills the draft). */
const focusRequest = ref<number>(0);
const newChatId = (): string => crypto.randomUUID();
/** The conversation shown; a new id until its first question is sent. */
const chatId = ref<string>(newChatId());
/** The last event of the shown conversation that is in `messages`. */
let lastSeq = 0;
/** Set while the shown conversation is being loaded from main; its events are in the snapshot. */
let loading: string | null = null;
/** Saved conversations, newest first. */
const chats = ref<CopilotChatSummary[]>([]);

/** Provider settings without keys; null until loaded. */
const settings = ref<CopilotSettingsView | null>(null);
/** A provider, its model and (where needed) its key are there. */
export const copilotConfigured = computed(() => !!settings.value && isConfigured(settings.value));
/** Questions are answered right away: set up, and the notice about what is sent was read. */
export const copilotReady = computed(() => copilotConfigured.value && !!settings.value?.noticeAccepted);
const modelLabel = computed(() => (settings.value?.provider ? modelOf(settings.value, settings.value.provider) : ''));

async function loadSettings(): Promise<void> {
	try {
		settings.value = await window.api.copilot.settings();
	} catch {
		settings.value = null;
	}
}
/** The settings page changed them. */
const applySettings = (next: CopilotSettingsView): void => void (settings.value = next);

const { activeTab, selectedClusterId } = useTabs();
const { clusterById, namespaceOf } = useClusters();

/** A question about another cluster than the one shown (askCopilot), until it is sent or a new chat starts. */
const askedCluster = ref<string | null>(null);
/** The open tab, when it belongs to the cluster the question is about. */
const contextTab = computed<Tab | null>(() => (activeTab.value && (!askedCluster.value || activeTab.value.clusterId === askedCluster.value) ? activeTab.value : null));
/** The cluster the copilot "sees": the active tab's, else the one selected in the explorer. */
const cluster = computed<Cluster | null>(() => clusterById(askedCluster.value ?? activeTab.value?.clusterId ?? selectedClusterId.value ?? '') ?? null);

/** What goes along with each question. */
function currentContext(): CopilotContext {
	const locale = i18n.global.locale.value;
	if (!cluster.value) return { locale };
	const tab = contextTab.value;
	if (!tab) return { locale, clusterId: cluster.value.id, tab: 'cluster' };
	const namespace = tab.kind === 'resource' ? namespaceOf(tab.clusterId) || undefined : tab.namespace;
	return { locale, clusterId: cluster.value.id, tab: tab.kind, type: tab.type, namespace, name: tab.name, container: tab.container };
}

const replying = (): CopilotChatMessage | undefined => {
	const last = messages.value.at(-1);
	return last?.role === 'assistant' && last.pending ? last : undefined;
};
/** The shown conversation is answering. */
const streaming = computed(() => !!replying());

function finish(patch: Partial<CopilotChatMessage>): void {
	const reply = replying();
	if (reply) Object.assign(reply, { pending: false }, patch);
}

async function refreshChats(): Promise<void> {
	try {
		chats.value = await window.api.copilot.chats();
	} catch {
		chats.value = [];
	}
}

const { phase } = useSession();

function onEvent(event: CopilotEvent): void {
	if (phase.value !== 'unlocked') return;
	if (event.chatId === chatId.value && loading !== event.chatId && event.seq > lastSeq) {
		lastSeq = event.seq;
		applyCopilotEvent(messages.value, event);
	}
	if (event.type === 'done' || event.type === 'error') void refreshChats();
}
window.api.copilot.onEvent(onEvent);

async function send(text: string = draft.value): Promise<void> {
	const prompt = text.trim();
	if (!prompt || streaming.value || !copilotReady.value) return;
	draft.value = '';
	// The same two messages main adds; its events then fill the answer.
	const id = chatId.value;
	const context = currentContext();
	askedCluster.value = null;
	const nextId = (messages.value.at(-1)?.id ?? 0) + 1;
	messages.value.push({ id: nextId, role: 'user', text: prompt, parts: [] }, { id: nextId + 1, role: 'assistant', text: '', parts: [], pending: true });
	try {
		const summary = await window.api.copilot.send(id, prompt, context);
		chats.value = [summary, ...chats.value.filter(c => c.id !== summary.id)];
	} catch (err) {
		if (chatId.value === id) finish({ error: cleanError(err) });
	}
}

function stop(): void {
	if (!streaming.value) return;
	const id = chatId.value;
	void window.api.copilot.stop(id);
	// Main confirms with `done: stopped`; this only keeps a hanging request from blocking the composer.
	setTimeout(() => {
		if (chatId.value === id && replying()) finish({ stopped: true });
	}, 4000);
}

function show(id: string, list: CopilotChatMessage[], seq: number): void {
	chatId.value = id;
	messages.value = list;
	lastSeq = seq;
}

/** A new, empty conversation; one still answering goes on in the background. */
function newChat(): void {
	loading = null;
	show(newChatId(), [], 0);
	draft.value = '';
	askedCluster.value = null;
	focusRequest.value++;
}

/** Shows a saved conversation (main's copy, so it includes what happened while it was in the background). */
async function openChat(id: string): Promise<void> {
	if (id === chatId.value && loading !== id) return;
	loading = id;
	askedCluster.value = null;
	show(id, [], 0);
	try {
		const snapshot = await window.api.copilot.loadChat(id);
		if (chatId.value !== id) return;
		loading = null;
		if (!snapshot) {
			newChat();
			void refreshChats();
			return;
		}
		show(id, snapshot.messages, snapshot.seq);
		focusRequest.value++;
	} catch {
		if (chatId.value === id) newChat();
	}
}

async function renameChat(id: string, title: string): Promise<void> {
	if (!title.trim()) return;
	await window.api.copilot.renameChat(id, title);
	await refreshChats();
}

/** Asks first; deleting the shown conversation starts a new one. */
async function deleteChat(id: string): Promise<void> {
	const t = i18n.global.t;
	const title = chats.value.find(c => c.id === id)?.title ?? '';
	const ok = await useConfirm().confirm({ title: t('copilot.chats.deleteTitle'), message: t('copilot.chats.deleteMessage', { title }), confirmLabel: t('copilot.chats.delete'), cancelLabel: t('copilot.chats.cancel'), destructive: true });
	if (!ok) return;
	await window.api.copilot.deleteChat(id);
	if (id === chatId.value) newChat();
	await refreshChats();
}

async function acceptNotice(): Promise<void> {
	settings.value = await window.api.copilot.updateSettings({ noticeAccepted: true });
	focusRequest.value++;
}

/**
 * Opens the copilot on a new conversation with this question, about `clusterId` or else what is shown.
 * Asked right away when it is ready, else left in the composer next to the setup.
 */
export function askCopilot(text: string, clusterId?: string): void {
	open.value = true;
	newChat();
	askedCluster.value = clusterId ?? null;
	if (copilotReady.value) void send(text);
	else draft.value = text;
}

function toggle(): void {
	open.value = !open.value;
	if (open.value) focusRequest.value++;
}

function saveWidth(): void {
	localStorage.setItem(WIDTH_KEY, String(width.value));
}

function resetWidth(): void {
	width.value = DEFAULT_WIDTH;
	localStorage.removeItem(WIDTH_KEY);
}

// Locking forgets the shown chat, the list and the account's settings; main drops its copies too, the
// vault keeps them encrypted.
watch(
	phase,
	next => {
		if (next === 'unlocked') {
			void loadSettings();
			void refreshChats();
		} else {
			newChat();
			chats.value = [];
			settings.value = null;
		}
	},
	{ immediate: true },
);

export function useCopilot() {
	return {
		open,
		width,
		messages,
		draft,
		streaming,
		focusRequest,
		chatId,
		chats,
		cluster,
		contextTab,
		settings,
		configured: copilotConfigured,
		ready: copilotReady,
		modelLabel,
		loadSettings,
		applySettings,
		acceptNotice,
		refreshChats,
		openChat,
		renameChat,
		deleteChat,
		send,
		stop,
		newChat,
		toggle,
		close: (): void => void (open.value = false),
		saveWidth,
		resetWidth,
	};
}
