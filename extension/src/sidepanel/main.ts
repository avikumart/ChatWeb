import { ChatWebApiClient } from '../api/client';
import {
  consumePendingPrompt,
  getActiveTab,
  isInjectableUrl,
  loadSettings,
  saveSettings,
  sendMessageToTab,
} from '../shared/storage';
import type {
  ActionExecutionResult,
  AiProvider,
  ChatMessage,
  Citation,
  ExtensionMessage,
  ExtensionSettings,
  PageAction,
  PageContext,
  ThemeMode,
  VoiceHudState,
} from '../types';
import { SpeechController } from '../voice/speech';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const els = {
  statusPill: $<HTMLSpanElement>('status-pill'),
  statusText: $<HTMLSpanElement>('status-text'),
  btnClearHl: $<HTMLButtonElement>('btn-clear-hl'),
  btnHud: $<HTMLButtonElement>('btn-hud'),
  btnTheme: $<HTMLButtonElement>('btn-theme'),
  btnSettings: $<HTMLButtonElement>('btn-settings'),
  pageTitle: $<HTMLDivElement>('page-title'),
  pageMeta: $<HTMLDivElement>('page-meta'),
  btnRefresh: $<HTMLButtonElement>('btn-refresh'),
  voiceOrb: $<HTMLButtonElement>('voice-orb'),
  btnPtt: $<HTMLButtonElement>('btn-ptt'),
  btnContinuous: $<HTMLButtonElement>('btn-continuous'),
  btnStopSpeak: $<HTMLButtonElement>('btn-stop-speak'),
  transcriptBar: $<HTMLDivElement>('transcript-bar'),
  chatThread: $<HTMLElement>('chat-thread'),
  composer: $<HTMLFormElement>('composer'),
  promptInput: $<HTMLTextAreaElement>('prompt-input'),
  btnSend: $<HTMLButtonElement>('btn-send'),
  settingsBackdrop: $<HTMLDivElement>('settings-backdrop'),
  settingsDrawer: $<HTMLElement>('settings-drawer'),
  btnCloseSettings: $<HTMLButtonElement>('btn-close-settings'),
  settingsForm: $<HTMLFormElement>('settings-form'),
  setBackendUrl: $<HTMLInputElement>('set-backend-url'),
  setProvider: $<HTMLSelectElement>('set-provider'),
  setApiKey: $<HTMLInputElement>('set-api-key'),
  setVoice: $<HTMLSelectElement>('set-voice'),
  setRate: $<HTMLInputElement>('set-rate'),
  rateLabel: $<HTMLElement>('rate-label'),
  setAutoSpeak: $<HTMLInputElement>('set-auto-speak'),
  setTheme: $<HTMLSelectElement>('set-theme'),
  settingsFeedback: $<HTMLDivElement>('settings-feedback'),
};

let settings: ExtensionSettings;
let apiClient: ChatWebApiClient;
let currentPage: PageContext | null = null;
let currentTabId: number | null = null;
let sessionId: string | undefined;
let messages: ChatMessage[] = [];
let activeAbort: AbortController | null = null;
let hudState: VoiceHudState = 'idle';
let muted = false;

const speech = new SpeechController({
  onTranscript: (text, isFinal) => {
    setTranscript(text);
    syncHud(isFinal ? 'thinking' : 'listening', text);
    if (isFinal) {
      if (!settings.continuousMode) {
        speech.stopListening();
      }
      void handleUserPrompt(text, true);
    }
  },
  onListeningChange: (listening) => {
    updateVoiceUi(listening ? 'listening' : speech.isSpeaking() ? 'speaking' : 'idle');
    els.btnPtt.textContent = listening ? 'Stop mic' : 'Talk';
    els.btnPtt.classList.toggle('active', listening);
    if (listening) {
      setTranscript('Listening… speak a question or command');
    }
  },
  onSpeakingChange: (speaking) => {
    els.btnStopSpeak.classList.toggle('hidden', !speaking);
    if (speaking) {
      updateVoiceUi('speaking');
    } else if (!speech.isListening()) {
      updateVoiceUi('idle');
    }
  },
  onError: (errMsg) => {
    setTranscript(errMsg);
    updateVoiceUi('error');
    setTimeout(() => {
      if (hudState === 'error') updateVoiceUi('idle');
    }, 3000);
  },
});

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function resolveTheme(mode: ThemeMode): 'dark' | 'light' {
  if (mode === 'system') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return mode;
}

function applyTheme(mode: ThemeMode): void {
  document.documentElement.setAttribute('data-theme', resolveTheme(mode));
}

function setTranscript(text: string): void {
  els.transcriptBar.textContent = text;
}

function updateVoiceUi(state: VoiceHudState): void {
  hudState = state;
  els.voiceOrb.className = `voice-orb ${state}`;
  syncHud(state);
}

function syncHud(state: VoiceHudState, transcript?: string): void {
  if (currentTabId === null) return;
  void sendMessageToTab(currentTabId, {
    type: 'UPDATE_VOICE_HUD',
    state,
    transcript,
    muted,
  });
}

async function checkHealth(): Promise<void> {
  try {
    const health = await apiClient.health();
    els.statusPill.classList.remove('offline');
    els.statusPill.classList.add('online');
    els.statusText.textContent = `Online · ${health.aiProvider}`;
  } catch {
    els.statusPill.classList.remove('online');
    els.statusPill.classList.add('offline');
    els.statusText.textContent = 'Offline';
  }
}

async function refreshPageContext(): Promise<void> {
  const tab = await getActiveTab();
  if (!tab?.id) {
    els.pageTitle.textContent = 'No active tab';
    els.pageMeta.textContent = 'Open a website to chat with it';
    return;
  }
  currentTabId = tab.id;

  if (!isInjectableUrl(tab.url)) {
    currentPage = null;
    els.pageTitle.textContent = tab.title || 'Restricted browser page';
    els.pageMeta.textContent = 'Navigate to an http(s) webpage to extract content';
    return;
  }

  els.pageTitle.textContent = tab.title || 'Reading page…';
  els.pageMeta.textContent = 'Extracting readable chunks…';

  const res = await sendMessageToTab<{ ok: boolean; page?: PageContext; error?: string }>(
    tab.id,
    { type: 'EXTRACT_PAGE' }
  );

  if (res?.ok && res.page) {
    currentPage = res.page;
    let domain = res.page.url;
    try {
      domain = new URL(res.page.url).hostname;
    } catch {
      // keep raw
    }
    els.pageTitle.textContent = res.page.title || domain;
    const words =
      res.page.metadata?.wordCount ||
      String(res.page.chunks.reduce((sum, c) => sum + c.wordCount, 0));
    els.pageMeta.textContent = `${domain} · ${res.page.chunks.length} chunks · ${words} words`;

    // Silently index page with backend if reachable
    apiClient
      .indexPage(res.page)
      .then((indexed) => {
        sessionId = indexed.sessionId;
      })
      .catch(() => {
        // Offline or unreachable — will retry when user chats
      });
  } else {
    els.pageTitle.textContent = tab.title || 'Unable to scan page';
    els.pageMeta.textContent = res?.error || 'Refresh the tab and try again';
  }
}

async function executeActionOnPage(action: PageAction): Promise<ActionExecutionResult | null> {
  if (action.type === 'read_aloud') {
    const text =
      action.targetText ||
      messages.filter((m) => m.role === 'assistant').slice(-1)[0]?.content ||
      currentPage?.chunks
        .slice(0, 3)
        .map((c) => c.text)
        .join(' ') ||
      '';
    if (text && !muted) speech.speak(text);
    return { ok: true, action: action.type, message: 'Reading aloud.' };
  }

  if (action.type === 'open_settings') {
    openSettings();
    return { ok: true, action: action.type, message: 'Opened settings.' };
  }

  if (currentTabId === null) return null;
  return sendMessageToTab<ActionExecutionResult>(currentTabId, {
    type: 'EXECUTE_ACTION',
    action,
  });
}

function renderEmptyState(): void {
  const wrap = document.createElement('div');
  wrap.className = 'empty-state';
  const h3 = document.createElement('h3');
  h3.textContent = 'Talk to any website';
  const p = document.createElement('p');
  p.textContent =
    'Tap the voice orb, use quick chips, or ask a question. Citations highlight passages right on the page.';
  wrap.append(h3, p);
  els.chatThread.appendChild(wrap);
}

function renderMessages(): void {
  els.chatThread.innerHTML = '';
  if (messages.length === 0) {
    renderEmptyState();
    return;
  }

  for (const msg of messages) {
    const wrapper = document.createElement('article');
    wrapper.className = `msg ${msg.role}${msg.error ? ' error' : ''}`;

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.textContent = msg.content || (msg.streaming ? 'Thinking…' : '');
    wrapper.appendChild(bubble);

    if (msg.actions && msg.actions.length > 0) {
      const actionRow = document.createElement('div');
      actionRow.className = 'action-badges';
      for (const act of msg.actions) {
        const badge = document.createElement('span');
        badge.className = 'action-badge';
        badge.textContent = act.label || `${act.type.replace(/_/g, ' ')}`;
        actionRow.appendChild(badge);
      }
      wrapper.appendChild(actionRow);
    }

    if (msg.citations && msg.citations.length > 0) {
      const citRow = document.createElement('div');
      citRow.className = 'citations';
      msg.citations.forEach((cit: Citation, idx: number) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'citation-pill';
        btn.title = cit.quote;
        btn.textContent = `[${idx + 1}] ${cit.heading || cit.quote.slice(0, 28)}`;
        btn.addEventListener('click', () => {
          void executeActionOnPage({
            type: 'highlight',
            targetSelector: cit.selector,
            targetText: cit.quote.slice(0, 80),
            label: cit.heading || `Citation ${idx + 1}`,
          });
        });
        citRow.appendChild(btn);
      });
      wrapper.appendChild(citRow);
    }

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const metaLabel = document.createElement('span');
    const parts: string[] = [];
    if (msg.voiceMode) parts.push('Voice');
    if (msg.provider) parts.push(msg.provider);
    if (msg.latencyMs !== undefined) parts.push(`${msg.latencyMs}ms`);
    metaLabel.textContent = parts.join(' · ');
    if (metaLabel.textContent) meta.appendChild(metaLabel);

    if (msg.role === 'assistant' && msg.content && !msg.streaming) {
      const readBtn = document.createElement('button');
      readBtn.type = 'button';
      readBtn.className = 'msg-action-btn';
      readBtn.textContent = 'Read aloud';
      readBtn.addEventListener('click', () => {
        speech.speak(msg.content);
      });
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'msg-action-btn';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', () => {
        navigator.clipboard?.writeText(msg.content).catch(() => {});
        copyBtn.textContent = 'Copied';
        setTimeout(() => {
          copyBtn.textContent = 'Copy';
        }, 1200);
      });
      meta.append(readBtn, copyBtn);
    }

    if (meta.childNodes.length > 0) {
      wrapper.appendChild(meta);
    }

    els.chatThread.appendChild(wrapper);
  }

  els.chatThread.scrollTop = els.chatThread.scrollHeight;
}

async function handleUserPrompt(rawText: string, voiceMode = false): Promise<void> {
  const prompt = rawText.trim();
  if (!prompt) return;

  if (!currentPage) {
    await refreshPageContext();
  }

  activeAbort?.abort();
  activeAbort = new AbortController();
  speech.stopSpeaking();

  const userMsg: ChatMessage = {
    id: uid(),
    role: 'user',
    content: prompt,
    voiceMode,
    timestamp: new Date().toISOString(),
  };
  messages.push(userMsg);

  const assistantMsg: ChatMessage = {
    id: uid(),
    role: 'assistant',
    content: '',
    citations: [],
    actions: [],
    streaming: true,
    timestamp: new Date().toISOString(),
  };
  messages.push(assistantMsg);
  renderMessages();

  els.promptInput.value = '';
  els.promptInput.style.height = 'auto';
  els.btnSend.disabled = true;
  updateVoiceUi('thinking');
  syncHud('thinking', prompt);

  // If spoken, first check if it is a direct voice command
  if (voiceMode) {
    try {
      const cmd = await apiClient.voiceCommand(prompt, currentPage || undefined);
      if (cmd.isCommand && cmd.actions.length > 0) {
        assistantMsg.actions = cmd.actions;
        assistantMsg.content = cmd.spokenReply || `Done: ${cmd.intent}`;
        assistantMsg.streaming = false;
        assistantMsg.provider = 'voice-intent';
        for (const action of cmd.actions) {
          await executeActionOnPage(action);
        }
        renderMessages();
        els.btnSend.disabled = false;
        if (settings.autoSpeak && !muted) {
          speech.speak(assistantMsg.content);
        } else {
          updateVoiceUi('idle');
        }
        return;
      }
    } catch {
      // Fall through to chat flow
    }
  }

  const history = messages
    .slice(0, -2)
    .slice(-10)
    .map((m) => ({ role: m.role, content: m.content }));

  try {
    await apiClient.chatStream(
      {
        sessionId,
        message: prompt,
        page: currentPage || undefined,
        history,
        voiceMode,
        signal: activeAbort.signal,
      },
      {
        onToken: (token) => {
          assistantMsg.content += token;
          renderMessages();
        },
        onCitations: (citations) => {
          assistantMsg.citations = citations;
          renderMessages();
        },
        onActions: (actions) => {
          assistantMsg.actions = actions;
          for (const action of actions) {
            void executeActionOnPage(action);
          }
          renderMessages();
        },
        onDone: (done) => {
          if (done.sessionId) sessionId = done.sessionId;
          if (!assistantMsg.content && done.reply) assistantMsg.content = done.reply;
          if (done.provider) assistantMsg.provider = done.provider;
          if (done.latencyMs !== undefined) assistantMsg.latencyMs = done.latencyMs;
          assistantMsg.streaming = false;
          renderMessages();
        },
        onError: (errMsg) => {
          assistantMsg.content = errMsg;
          assistantMsg.error = true;
          assistantMsg.streaming = false;
          renderMessages();
        },
      }
    );
  } catch (streamErr) {
    // Fallback to standard POST /api/chat if streaming fails
    try {
      const resp = await apiClient.chat({
        sessionId,
        message: prompt,
        page: currentPage || undefined,
        history,
        voiceMode,
        signal: activeAbort.signal,
      });
      sessionId = resp.sessionId;
      assistantMsg.content = resp.reply;
      assistantMsg.citations = resp.citations;
      assistantMsg.actions = resp.actions;
      assistantMsg.provider = resp.provider;
      assistantMsg.latencyMs = resp.latencyMs;
      assistantMsg.streaming = false;
      for (const action of resp.actions || []) {
        void executeActionOnPage(action);
      }
      renderMessages();
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : streamErr instanceof Error
            ? streamErr.message
            : 'Unable to reach ChatWeb backend.';
      assistantMsg.content = message;
      assistantMsg.error = true;
      assistantMsg.streaming = false;
      renderMessages();
    }
  } finally {
    els.btnSend.disabled = false;
    activeAbort = null;
  }

  if (settings.autoSpeak && !muted && !assistantMsg.error && assistantMsg.content) {
    speech.speak(assistantMsg.content);
  } else {
    updateVoiceUi('idle');
    syncHud('idle', assistantMsg.content.slice(0, 80));
  }
}

function populateVoices(): void {
  const voices = speech.getVoices();
  const prev = settings?.voiceName || '';
  els.setVoice.innerHTML = '<option value="">System default</option>';
  for (const v of voices) {
    const opt = document.createElement('option');
    opt.value = v.name;
    opt.textContent = `${v.name} (${v.lang})`;
    if (v.name === prev) opt.selected = true;
    els.setVoice.appendChild(opt);
  }
}

function openSettings(): void {
  els.setBackendUrl.value = settings.backendUrl;
  els.setProvider.value = settings.provider;
  els.setApiKey.value = settings.apiKey;
  els.setRate.value = String(settings.speechRate);
  els.rateLabel.textContent = `${settings.speechRate.toFixed(1)}×`;
  els.setAutoSpeak.checked = settings.autoSpeak;
  els.setTheme.value = settings.theme;
  populateVoices();
  els.settingsFeedback.textContent = '';
  els.settingsBackdrop.classList.remove('hidden');
  els.settingsDrawer.classList.remove('hidden');
}

function closeSettings(): void {
  els.settingsBackdrop.classList.add('hidden');
  els.settingsDrawer.classList.add('hidden');
}

function toggleListening(): void {
  if (speech.isListening()) {
    speech.stopListening();
  } else {
    speech.startListening({ continuous: settings.continuousMode });
  }
}

function bindEvents(): void {
  els.btnRefresh.addEventListener('click', () => {
    void refreshPageContext();
  });

  els.btnClearHl.addEventListener('click', () => {
    if (currentTabId !== null) {
      void sendMessageToTab(currentTabId, { type: 'CLEAR_HIGHLIGHTS' });
    }
  });

  els.btnHud.addEventListener('click', () => {
    if (currentTabId !== null) {
      void sendMessageToTab(currentTabId, { type: 'TOGGLE_VOICE_HUD' });
    }
  });

  els.btnTheme.addEventListener('click', async () => {
    const nextTheme: ThemeMode = resolveTheme(settings.theme) === 'dark' ? 'light' : 'dark';
    settings = await saveSettings({ theme: nextTheme });
    applyTheme(settings.theme);
  });

  els.btnSettings.addEventListener('click', openSettings);
  els.btnCloseSettings.addEventListener('click', closeSettings);
  els.settingsBackdrop.addEventListener('click', closeSettings);

  els.setRate.addEventListener('input', () => {
    els.rateLabel.textContent = `${Number(els.setRate.value).toFixed(1)}×`;
  });

  els.settingsForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    settings = await saveSettings({
      backendUrl: els.setBackendUrl.value,
      provider: els.setProvider.value as AiProvider,
      apiKey: els.setApiKey.value,
      voiceName: els.setVoice.value,
      speechRate: Number(els.setRate.value),
      autoSpeak: els.setAutoSpeak.checked,
      theme: els.setTheme.value as ThemeMode,
    });
    apiClient.updateSettings(settings);
    speech.setVoiceOptions(settings.voiceName, settings.speechRate);
    applyTheme(settings.theme);
    els.settingsFeedback.textContent = 'Settings saved';
    await checkHealth();
  });

  els.voiceOrb.addEventListener('click', toggleListening);
  els.btnPtt.addEventListener('click', toggleListening);

  els.btnContinuous.addEventListener('click', async () => {
    const next = !settings.continuousMode;
    settings = await saveSettings({ continuousMode: next });
    els.btnContinuous.setAttribute('aria-pressed', String(next));
    els.btnContinuous.classList.toggle('active', next);
    if (next && !speech.isListening()) {
      speech.startListening({ continuous: true });
    } else if (!next && speech.isListening()) {
      speech.stopListening();
    }
  });

  els.btnStopSpeak.addEventListener('click', () => {
    speech.stopSpeaking();
    updateVoiceUi('idle');
  });

  for (const chip of Array.from(document.querySelectorAll<HTMLButtonElement>('.chip'))) {
    chip.addEventListener('click', () => {
      const prompt = chip.getAttribute('data-prompt');
      const action = chip.getAttribute('data-action');
      if (action === 'read-aloud') {
        void executeActionOnPage({ type: 'read_aloud' });
      } else if (prompt) {
        void handleUserPrompt(prompt, false);
      }
    });
  }

  els.composer.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void handleUserPrompt(els.promptInput.value, false);
  });

  els.promptInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void handleUserPrompt(els.promptInput.value, false);
    }
  });

  els.promptInput.addEventListener('input', () => {
    els.promptInput.style.height = 'auto';
    els.promptInput.style.height = `${Math.min(els.promptInput.scrollHeight, 110)}px`;
  });

  chrome.runtime?.onMessage.addListener((message: ExtensionMessage) => {
    if (message?.type === 'VOICE_HUD_EVENT') {
      if (message.event === 'stop') {
        speech.stopSpeaking();
        speech.stopListening();
        updateVoiceUi('idle');
      } else if (message.event === 'toggle_mute') {
        muted = !muted;
        if (muted) speech.stopSpeaking();
      } else if (message.event === 'toggle_listen') {
        toggleListening();
      }
    } else if (message?.type === 'OPEN_SIDEPANEL_WITH_PROMPT') {
      void handleUserPrompt(message.prompt, false);
    }
  });

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.onvoiceschanged = populateVoices;
  }
}

async function init(): Promise<void> {
  settings = await loadSettings();
  apiClient = new ChatWebApiClient(settings);
  speech.setVoiceOptions(settings.voiceName, settings.speechRate);
  applyTheme(settings.theme);

  els.btnContinuous.setAttribute('aria-pressed', String(settings.continuousMode));
  els.btnContinuous.classList.toggle('active', settings.continuousMode);

  renderMessages();
  bindEvents();

  if (!speech.isSttSupported()) {
    setTranscript('Voice input unavailable in this browser — text chat works normally.');
  }

  await Promise.all([checkHealth(), refreshPageContext()]);

  // Execute any queued prompt from context menu or popup
  const pending = await consumePendingPrompt();
  if (pending?.prompt) {
    void handleUserPrompt(pending.prompt, false);
  }
}

void init();
