import { useCallback, useEffect, useRef, useState } from "react";
import { Globe, MessageSquare, ShieldAlert } from "lucide-react";
import {
  ApiError,
  VoiceWebSocketClient,
  extractUrl,
  fetchHealth,
  fetchSamples,
  indexPage,
  sendChat,
  sendVoiceCommand,
  streamChat,
} from "./api/client";
import { ChatPanel } from "./components/ChatPanel";
import { ExtensionModal } from "./components/ExtensionModal";
import { Navbar } from "./components/Navbar";
import { PageViewer, type HighlightTarget } from "./components/PageViewer";
import { SettingsDrawer } from "./components/SettingsDrawer";
import type {
  AppSettings,
  ChatMessage,
  Citation,
  HealthResponse,
  PageAction,
  PageContext,
  SamplePage,
  TransportMode,
  ViewerMode,
  VoiceState,
  WsServerMessage,
} from "./types";
import { buildPageFromPaste } from "./utils/sanitize";
import { useVoice } from "./voice/useVoice";

const SETTINGS_KEY = "chatweb.settings.v1";

const DEFAULT_SETTINGS: AppSettings = {
  provider: "auto",
  apiKey: "",
  autoSpeak: false,
  ttsVoice: "",
  ttsRate: 1.0,
  theme: "dark",
  continuousVoice: false,
};

function loadSettings(): AppSettings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      ttsRate:
        typeof parsed.ttsRate === "number"
          ? Math.min(2, Math.max(0.6, parsed.ttsRate))
          : 1.0,
      theme: parsed.theme === "light" ? "light" : "dark",
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeSample(sample: SamplePage): PageContext {
  const base = sample.page;
  return {
    ...base,
    html: base.html || base.contentHtml || sample.html || "",
    url: base.url || sample.url || `https://samples.chatweb.local/${sample.id}`,
    title: base.title || sample.title,
  };
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);

  const [viewerMode, setViewerMode] = useState<ViewerMode>("samples");
  const [samples, setSamples] = useState<SamplePage[]>([]);
  const [samplesLoading, setSamplesLoading] = useState(true);
  const [selectedSampleId, setSelectedSampleId] = useState<string | null>(null);

  const [page, setPage] = useState<PageContext | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [activeTransport, setActiveTransport] =
    useState<TransportMode>("connecting");

  const [highlight, setHighlight] = useState<HighlightTarget | null>(null);
  const [hasHighlights, setHasHighlights] = useState(false);
  const [pendingConfirmAction, setPendingConfirmAction] =
    useState<PageAction | null>(null);

  const [mobileTab, setMobileTab] = useState<"page" | "chat">("page");
  const [extensionOpen, setExtensionOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const wsRef = useRef<VoiceWebSocketClient | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamingMsgIdRef = useRef<string | null>(null);
  const highlightNonceRef = useRef(0);
  const pageRef = useRef<PageContext | null>(null);
  const settingsRef = useRef(settings);
  const sessionIdRef = useRef<string | undefined>(sessionId);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  pageRef.current = page;
  settingsRef.current = settings;
  sessionIdRef.current = sessionId;

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3200);
  }, []);

  // Persist theme & settings
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", settings.theme);
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage quota errors
    }
  }, [settings]);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const triggerHighlight = useCallback(
    (target: Omit<HighlightTarget, "nonce">) => {
      highlightNonceRef.current += 1;
      setHighlight({ ...target, nonce: highlightNonceRef.current });
      if (!target.scrollDirection) {
        setHasHighlights(true);
      }
      setMobileTab((prev) => (window.innerWidth <= 920 ? "page" : prev));
    },
    [],
  );

  const clearHighlights = useCallback(() => {
    setHasHighlights(false);
    setHighlight(null);
  }, []);

  const executePageAction = useCallback(
    (action: PageAction, fromAuto = false) => {
      if (action.requiresConfirm && fromAuto) {
        setPendingConfirmAction(action);
        return;
      }

      const type = action.type.toLowerCase();
      if (type === "clear_highlights") {
        clearHighlights();
        showToast("Cleared highlights");
        return;
      }
      if (type === "open_settings") {
        setSettingsOpen(true);
        return;
      }
      if (type === "stop_speaking") {
        stopSpeakingRef.current();
        showToast("Stopped speaking");
        return;
      }
      if (type === "scroll" && action.direction) {
        triggerHighlight({
          scrollDirection: action.direction,
          label: action.label || `Scrolled ${action.direction}`,
        });
        showToast(action.label || `Scrolled ${action.direction}`);
        return;
      }
      if (type === "read_aloud") {
        const textToRead =
          action.targetText ||
          pageRef.current?.description ||
          pageRef.current?.chunks[0]?.text ||
          "";
        if (textToRead) {
          speakRef.current(textToRead);
          showToast("Reading passage aloud");
        }
        return;
      }
      if (
        action.targetSelector ||
        action.selector ||
        action.chunkId ||
        action.targetText
      ) {
        triggerHighlight({
          selector: action.targetSelector || action.selector,
          chunkId: action.chunkId,
          text: action.targetText,
          label: action.label || action.description || "Highlighted section",
        });
        if (action.label) showToast(action.label);
      }
    },
    [clearHighlights, showToast, triggerHighlight],
  );

  const handleCitationClick = useCallback(
    (citation: Citation) => {
      triggerHighlight({
        selector: citation.selector,
        chunkId: citation.chunkId,
        text: citation.quote,
        label: citation.heading || citation.label || "Citation",
      });
    },
    [triggerHighlight],
  );

  // Voice hook wired with send handler ref
  const submitTurnRef = useRef<
    (text: string, voiceMode?: boolean) => Promise<void>
  >(async () => {});

  const voice = useVoice({
    continuous: settings.continuousVoice,
    ttsVoice: settings.ttsVoice,
    ttsRate: settings.ttsRate,
    onFinalTranscript: (transcript) => {
      void submitTurnRef.current(transcript, true);
    },
    onBargeIn: () => {
      wsRef.current?.sendInterrupt();
    },
  });

  const speakRef = useRef(voice.speak);
  speakRef.current = voice.speak;
  const stopSpeakingRef = useRef(voice.stopSpeaking);
  stopSpeakingRef.current = voice.stopSpeaking;

  // Initialize /api/health and /api/samples
  useEffect(() => {
    let cancelled = false;
    const loadInitial = async () => {
      setHealthLoading(true);
      try {
        const h = await fetchHealth();
        if (!cancelled) setHealth(h);
      } catch {
        if (!cancelled) setHealth(null);
      } finally {
        if (!cancelled) setHealthLoading(false);
      }

      setSamplesLoading(true);
      try {
        const res = await fetchSamples();
        if (!cancelled && Array.isArray(res.samples)) {
          setSamples(res.samples);
          if (res.samples.length > 0) {
            const first = res.samples[0];
            setSelectedSampleId(first.id);
            if (first.suggestedPrompts?.length) {
              setSuggestions(first.suggestedPrompts);
            }
            const normalized = normalizeSample(first);
            setPage(normalized);
            void indexPage(normalized)
              .then((idx) => {
                if (cancelled) return;
                setSessionId(idx.sessionId);
                if (idx.suggestions?.length) setSuggestions(idx.suggestions);
              })
              .catch(() => {});
          }
        }
      } catch {
        if (!cancelled) setSamples([]);
      } finally {
        if (!cancelled) setSamplesLoading(false);
      }
    };

    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync page/settings updates into WS init
  const syncWsInit = useCallback(() => {
    if (!wsRef.current?.isOpen()) return;
    wsRef.current.sendInit({
      page: pageRef.current ?? undefined,
      sessionId: sessionIdRef.current,
      provider: settingsRef.current.provider,
      apiKey: settingsRef.current.apiKey,
    });
  }, []);

  // Manage Voice WebSocket lifecycle
  useEffect(() => {
    const client = new VoiceWebSocketClient({
      onOpen: () => {
        setWsConnected(true);
        setActiveTransport("ws");
        client.sendInit({
          page: pageRef.current ?? undefined,
          sessionId: sessionIdRef.current,
          provider: settingsRef.current.provider,
          apiKey: settingsRef.current.apiKey,
        });
      },
      onClose: () => {
        setWsConnected(false);
        setActiveTransport((prev) => (prev === "ws" ? "sse" : prev));
      },
      onError: () => {
        setWsConnected(false);
      },
      onMessage: (msg: WsServerMessage) => {
        if (msg.type === "ready") {
          setSessionId(msg.sessionId);
          setActiveTransport("ws");
          return;
        }
        if (msg.type === "token") {
          const activeId = streamingMsgIdRef.current;
          if (!activeId) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === activeId
                ? { ...m, content: m.content + msg.text, streaming: true }
                : m,
            ),
          );
          return;
        }
        if (msg.type === "result") {
          const activeId = streamingMsgIdRef.current;
          streamingMsgIdRef.current = null;
          setIsBusy(false);

          if (activeId) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === activeId
                  ? {
                      ...m,
                      content: msg.reply || m.content,
                      citations: msg.citations ?? m.citations,
                      actions: msg.actions ?? m.actions,
                      suggestions: msg.suggestions,
                      provider: msg.provider,
                      latencyMs: msg.latencyMs,
                      streaming: false,
                    }
                  : m,
              ),
            );
          }

          if (msg.actions?.length) {
            msg.actions.forEach((a) => executePageAction(a, true));
          }
          if (msg.citations?.length && msg.actions?.length === 0) {
            handleCitationClick(msg.citations[0]);
          }
          if (settingsRef.current.autoSpeak && (msg.spokenReply || msg.reply)) {
            speakRef.current(msg.spokenReply || msg.reply);
          }
          return;
        }
        if (msg.type === "interrupted") {
          const activeId = streamingMsgIdRef.current;
          streamingMsgIdRef.current = null;
          setIsBusy(false);
          if (activeId) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === activeId ? { ...m, streaming: false } : m,
              ),
            );
          }
          return;
        }
        if (msg.type === "error") {
          const activeId = streamingMsgIdRef.current;
          streamingMsgIdRef.current = null;
          setIsBusy(false);
          if (activeId) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === activeId
                  ? {
                      ...m,
                      content: msg.message || "Voice request failed.",
                      streaming: false,
                      error: true,
                    }
                  : m,
              ),
            );
          }
        }
      },
    });

    wsRef.current = client;
    client.connect();

    return () => {
      client.disconnect();
      wsRef.current = null;
    };
  }, [executePageAction, handleCitationClick]);

  // Re-send init when page, provider, or apiKey changes
  useEffect(() => {
    syncWsInit();
  }, [page, settings.provider, settings.apiKey, sessionId, syncWsInit]);

  const loadNewPage = useCallback(
    async (nextPage: PageContext, sampleId: string | null) => {
      setPage(nextPage);
      setSelectedSampleId(sampleId);
      setPageError(null);
      clearHighlights();
      setMessages([]);
      try {
        const indexed = await indexPage(nextPage);
        setSessionId(indexed.sessionId);
        setSuggestions(indexed.suggestions ?? []);
        showToast(`Loaded “${nextPage.title}” (${indexed.chunkCount} chunks)`);
      } catch {
        setSuggestions([]);
      }
    },
    [clearHighlights, showToast],
  );

  const handleSelectSample = useCallback(
    (sample: SamplePage) => {
      const normalized = normalizeSample(sample);
      if (sample.suggestedPrompts?.length) {
        setSuggestions(sample.suggestedPrompts);
      }
      void loadNewPage(normalized, sample.id);
    },
    [loadNewPage],
  );

  const handleExtractUrl = useCallback(
    async (url: string) => {
      setPageLoading(true);
      setPageError(null);
      try {
        const res = await extractUrl(url);
        await loadNewPage(res.page, null);
      } catch (err) {
        const message =
          err instanceof ApiError
            ? err.message
            : "Could not extract that URL. Check that it is a public http/https webpage.";
        setPageError(message);
      } finally {
        setPageLoading(false);
      }
    },
    [loadNewPage],
  );

  const handleLoadPaste = useCallback(
    (raw: string, title?: string) => {
      const built = buildPageFromPaste(raw, title);
      void loadNewPage(built, null);
    },
    [loadNewPage],
  );

  const stopStreaming = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    wsRef.current?.sendInterrupt();
    voice.stopSpeaking();
    const activeId = streamingMsgIdRef.current;
    streamingMsgIdRef.current = null;
    setIsBusy(false);
    if (activeId) {
      setMessages((prev) =>
        prev.map((m) => (m.id === activeId ? { ...m, streaming: false } : m)),
      );
    }
  }, [voice]);

  const submitTurn = useCallback(
    async (rawText: string, voiceMode = false) => {
      const text = rawText.trim();
      if (!text) return;

      // Barge-in if speaking
      if (voice.isSpeaking) {
        voice.stopSpeaking();
      }

      const userMsg: ChatMessage = {
        id: makeId("user"),
        role: "user",
        content: text,
        createdAt: Date.now(),
        voiceMode,
      };
      const assistantId = makeId("assistant");
      const assistantPlaceholder: ChatMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        createdAt: Date.now(),
        streaming: true,
        voiceMode,
      };

      setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);
      setIsBusy(true);
      streamingMsgIdRef.current = assistantId;
      setMobileTab("chat");

      // Prefer voice WebSocket when open for spoken turns or live streaming
      if (wsConnected && wsRef.current?.isOpen()) {
        setActiveTransport("ws");
        const sent = wsRef.current.sendTranscript(text, true);
        if (sent) return;
      }

      // Check voice command intent quickly when in voice mode or phrasing looks like a command
      const currentPage = pageRef.current ?? undefined;
      const looksLikeCommand =
        voiceMode ||
        /^(scroll|go to|jump to|highlight|read |clear highlight|open settings)/i.test(
          text,
        );

      if (looksLikeCommand) {
        try {
          const cmd = await sendVoiceCommand(text, currentPage);
          if (cmd.isCommand && cmd.actions?.length > 0) {
            streamingMsgIdRef.current = null;
            setIsBusy(false);
            cmd.actions.forEach((a) => executePageAction(a, true));
            const reply =
              cmd.spokenReply ||
              cmd.actions.map((a) => a.label || a.type).join(", ");
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: reply,
                      actions: cmd.actions,
                      provider: "local",
                      streaming: false,
                    }
                  : m,
              ),
            );
            if (settingsRef.current.autoSpeak && reply) {
              speakRef.current(reply);
            }
            return;
          }
        } catch {
          // Proceed seamlessly to chat stream
        }
      }

      // Fallback chain: SSE POST /api/chat/stream -> REST POST /api/chat
      const history = messages
        .filter((m) => !m.streaming && !m.error && (m.role === "user" || m.role === "assistant"))
        .slice(-10)
        .map((m) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        }));

      const payload = {
        sessionId: sessionIdRef.current,
        message: text,
        page: currentPage,
        history,
        voiceMode,
        provider: settingsRef.current.provider,
        apiKey: settingsRef.current.apiKey,
      };

      const controller = new AbortController();
      abortRef.current = controller;

      let receivedAny = false;
      try {
        setActiveTransport("sse");
        let fullText = "";
        let latestCitations: Citation[] = [];
        let latestActions: PageAction[] = [];

        await streamChat(
          payload,
          {
            onToken: (tok) => {
              receivedAny = true;
              fullText += tok;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? { ...m, content: fullText, streaming: true }
                    : m,
                ),
              );
            },
            onCitations: (cits) => {
              latestCitations = cits;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, citations: cits } : m,
                ),
              );
            },
            onActions: (acts) => {
              latestActions = acts;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, actions: acts } : m,
                ),
              );
            },
            onDone: (meta) => {
              if (meta.sessionId) setSessionId(meta.sessionId);
              const finalReply = meta.reply || fullText;
              const finalCitations = meta.citations ?? latestCitations;
              const finalActions = meta.actions ?? latestActions;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? {
                        ...m,
                        content: finalReply,
                        citations: finalCitations,
                        actions: finalActions,
                        suggestions: meta.suggestions,
                        provider: meta.provider,
                        latencyMs: meta.latencyMs,
                        streaming: false,
                      }
                    : m,
                ),
              );
              if (finalActions.length > 0) {
                finalActions.forEach((a) => executePageAction(a, true));
              } else if (finalCitations.length > 0) {
                handleCitationClick(finalCitations[0]);
              }
              if (settingsRef.current.autoSpeak && finalReply) {
                speakRef.current(finalReply);
              }
            },
            onError: (errMsg) => {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? {
                        ...m,
                        content: errMsg,
                        streaming: false,
                        error: true,
                      }
                    : m,
                ),
              );
            },
          },
          controller.signal,
        );

        streamingMsgIdRef.current = null;
        setIsBusy(false);
        return;
      } catch (err) {
        if ((err as Error).name === "AbortError") {
          streamingMsgIdRef.current = null;
          setIsBusy(false);
          return;
        }
        if (receivedAny) {
          streamingMsgIdRef.current = null;
          setIsBusy(false);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, streaming: false } : m,
            ),
          );
          return;
        }
      }

      // Final fallback: plain REST POST /api/chat
      try {
        setActiveTransport("rest");
        const res = await sendChat(payload);
        if (res.sessionId) setSessionId(res.sessionId);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content: res.reply,
                  citations: res.citations,
                  actions: res.actions,
                  suggestions: res.suggestions,
                  provider: res.provider,
                  latencyMs: res.latencyMs,
                  streaming: false,
                }
              : m,
          ),
        );
        if (res.actions?.length) {
          res.actions.forEach((a) => executePageAction(a, true));
        } else if (res.citations?.length) {
          handleCitationClick(res.citations[0]);
        }
        if (settingsRef.current.autoSpeak && res.reply) {
          speakRef.current(res.reply);
        }
      } catch (err) {
        setActiveTransport("offline");
        const msg =
          err instanceof ApiError
            ? err.message
            : "Could not reach the ChatWeb backend. Make sure the server is running.";
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: msg, streaming: false, error: true }
              : m,
          ),
        );
      } finally {
        streamingMsgIdRef.current = null;
        setIsBusy(false);
        abortRef.current = null;
      }
    },
    [executePageAction, handleCitationClick, messages, voice, wsConnected],
  );

  submitTurnRef.current = submitTurn;

  const voiceState: VoiceState = voice.isListening
    ? "listening"
    : voice.isSpeaking
      ? "speaking"
      : isBusy
        ? "thinking"
        : voice.errorMessage
          ? "error"
          : "idle";

  const handleSectionClick = useCallback(
    (heading: string) => {
      showToast(`Selected “${heading.slice(0, 40)}”`);
    },
    [showToast],
  );

  return (
    <div className="app-shell">
      <div className="ambient-glow ambient-glow-1" aria-hidden="true" />
      <div className="ambient-glow ambient-glow-2" aria-hidden="true" />

      <Navbar
        health={health}
        healthLoading={healthLoading}
        theme={settings.theme}
        onToggleTheme={() =>
          updateSettings({ theme: settings.theme === "dark" ? "light" : "dark" })
        }
        onOpenExtension={() => setExtensionOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="mobile-tabs" role="tablist" aria-label="Workspace view">
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === "page"}
          className={`mobile-tab ${mobileTab === "page" ? "active" : ""}`}
          onClick={() => setMobileTab("page")}
        >
          <Globe size={15} aria-hidden="true" />
          <span>Webpage</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === "chat"}
          className={`mobile-tab ${mobileTab === "chat" ? "active" : ""}`}
          onClick={() => setMobileTab("chat")}
        >
          <MessageSquare size={15} aria-hidden="true" />
          <span>Voice &amp; Chat</span>
        </button>
      </div>

      <main className={`studio-grid mobile-show-${mobileTab}`}>
        <PageViewer
          mode={viewerMode}
          onModeChange={setViewerMode}
          samples={samples}
          samplesLoading={samplesLoading}
          selectedSampleId={selectedSampleId}
          onSelectSample={handleSelectSample}
          page={page}
          pageLoading={pageLoading}
          error={pageError}
          onDismissError={() => setPageError(null)}
          onExtractUrl={(u) => void handleExtractUrl(u)}
          onLoadPaste={handleLoadPaste}
          highlight={highlight}
          hasHighlights={hasHighlights}
          onClearHighlights={clearHighlights}
          onSectionClick={handleSectionClick}
        />

        <ChatPanel
          messages={messages}
          suggestions={suggestions}
          transportMode={activeTransport}
          isBusy={isBusy}
          voiceState={voiceState}
          audioLevel={voice.audioLevel}
          sttSupported={voice.sttSupported}
          ttsSupported={voice.ttsSupported}
          isListening={voice.isListening}
          isSpeaking={voice.isSpeaking}
          continuous={settings.continuousVoice}
          autoSpeak={settings.autoSpeak}
          liveTranscript={voice.liveTranscript}
          voiceError={voice.errorMessage}
          onSendMessage={(text, isVoice) => void submitTurn(text, isVoice)}
          onStopStreaming={stopStreaming}
          onCitationClick={handleCitationClick}
          onActionClick={(action) => executePageAction(action, false)}
          onReadAloud={(text) => voice.speak(text)}
          onToggleListen={voice.toggleListening}
          onToggleContinuous={() =>
            updateSettings({ continuousVoice: !settings.continuousVoice })
          }
          onToggleAutoSpeak={() =>
            updateSettings({ autoSpeak: !settings.autoSpeak })
          }
          onStopSpeaking={voice.stopSpeaking}
          onDismissVoiceError={voice.clearError}
          pageTitle={page?.title}
        />
      </main>

      <ExtensionModal
        open={extensionOpen}
        downloadAvailable={Boolean(health?.features?.extensionDownload)}
        onClose={() => setExtensionOpen(false)}
      />

      <SettingsDrawer
        open={settingsOpen}
        settings={settings}
        voices={voice.voices}
        ttsSupported={voice.ttsSupported}
        onUpdate={updateSettings}
        onTestVoice={() =>
          voice.speak(
            "Hello! ChatWeb voice interface is ready to explore any website.",
          )
        }
        onClose={() => setSettingsOpen(false)}
      />

      {pendingConfirmAction && (
        <div
          className="modal-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="confirm-action-title"
        >
          <div className="modal-card modal-card-sm">
            <div className="modal-header">
              <div className="modal-title-group">
                <div className="modal-icon-badge badge-warn" aria-hidden="true">
                  <ShieldAlert size={18} />
                </div>
                <div>
                  <h2 id="confirm-action-title">Confirm Action</h2>
                  <p className="modal-subtitle">
                    {pendingConfirmAction.confirmMessage ||
                      pendingConfirmAction.reason ||
                      "This action may modify page state."}
                  </p>
                </div>
              </div>
            </div>
            <p className="confirm-body">
              Allow ChatWeb to execute:{" "}
              <strong>
                {pendingConfirmAction.label ||
                  pendingConfirmAction.description ||
                  pendingConfirmAction.type}
              </strong>
              ?
            </p>
            <div className="modal-footer">
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setPendingConfirmAction(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  const act = pendingConfirmAction;
                  setPendingConfirmAction(null);
                  executePageAction({ ...act, requiresConfirm: false }, false);
                }}
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast-pill" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
