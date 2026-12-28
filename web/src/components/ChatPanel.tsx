import { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Mic,
  Navigation,
  Quote,
  Send,
  Square,
  Volume2,
  Zap,
} from "lucide-react";
import type {
  ChatMessage,
  Citation,
  PageAction,
  TransportMode,
  VoiceState,
} from "../types";
import { formatProviderLabel } from "./Navbar";
import { VoiceOrb } from "./VoiceOrb";

export interface ChatPanelProps {
  messages: ChatMessage[];
  suggestions: string[];
  transportMode: TransportMode;
  isBusy: boolean;
  voiceState: VoiceState;
  audioLevel: number;
  sttSupported: boolean;
  ttsSupported: boolean;
  isListening: boolean;
  isSpeaking: boolean;
  continuous: boolean;
  autoSpeak: boolean;
  liveTranscript: string;
  voiceError: string | null;
  onSendMessage: (text: string, voiceMode?: boolean) => void;
  onStopStreaming: () => void;
  onCitationClick: (citation: Citation) => void;
  onActionClick: (action: PageAction) => void;
  onReadAloud: (text: string) => void;
  onToggleListen: () => void;
  onToggleContinuous: () => void;
  onToggleAutoSpeak: () => void;
  onStopSpeaking: () => void;
  onDismissVoiceError: () => void;
  pageTitle?: string;
}

const DEFAULT_PROMPTS = [
  "Summarize this page",
  "Key takeaways",
  "Explain simply",
  "What actions are on this page?",
];

const VOICE_HINTS = [
  "Say: Scroll to pricing",
  "Say: Read the overview aloud",
];

function transportLabel(mode: TransportMode): string {
  switch (mode) {
    case "ws":
      return "WS Live";
    case "sse":
      return "SSE Stream";
    case "rest":
      return "REST";
    case "connecting":
      return "Connecting";
    default:
      return "Offline";
  }
}

export function ChatPanel({
  messages,
  suggestions,
  transportMode,
  isBusy,
  voiceState,
  audioLevel,
  sttSupported,
  ttsSupported,
  isListening,
  isSpeaking,
  continuous,
  autoSpeak,
  liveTranscript,
  voiceError,
  onSendMessage,
  onStopStreaming,
  onCitationClick,
  onActionClick,
  onReadAloud,
  onToggleListen,
  onToggleContinuous,
  onToggleAutoSpeak,
  onStopSpeaking,
  onDismissVoiceError,
  pageTitle,
}: ChatPanelProps) {
  const [input, setInput] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof threadEndRef.current?.scrollIntoView === "function") {
      threadEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, messages[messages.length - 1]?.content]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isBusy) return;
    setInput("");
    onSendMessage(trimmed, false);
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const activePrompts =
    suggestions.length > 0 ? suggestions.slice(0, 4) : DEFAULT_PROMPTS;

  return (
    <section className="pane chat-pane" aria-label="Voice and Chat Interface">
      <div className="chat-header-row">
        <div className="chat-title-wrap">
          <Zap size={15} className="accent-icon" aria-hidden="true" />
          <span className="chat-pane-title">Voice &amp; Chat Copilot</span>
        </div>
        <span className={`transport-pill transport-${transportMode}`}>
          {transportLabel(transportMode)}
        </span>
      </div>

      <VoiceOrb
        state={voiceState}
        audioLevel={audioLevel}
        sttSupported={sttSupported}
        ttsSupported={ttsSupported}
        isListening={isListening}
        isSpeaking={isSpeaking}
        continuous={continuous}
        autoSpeak={autoSpeak}
        liveTranscript={liveTranscript}
        voiceError={voiceError}
        onToggleListen={onToggleListen}
        onToggleContinuous={onToggleContinuous}
        onToggleAutoSpeak={onToggleAutoSpeak}
        onStopSpeaking={onStopSpeaking}
        onDismissError={onDismissVoiceError}
      />

      <div className="chat-thread" role="log" aria-live="polite">
        {messages.length === 0 ? (
          <div className="chat-empty">
            <p className="chat-empty-title">
              {pageTitle
                ? `Ready to talk about “${pageTitle}”`
                : "Ask anything about the loaded webpage"}
            </p>
            <p className="chat-empty-sub">
              Answers are grounded with clickable citations that highlight the
              exact passage on the left.
            </p>

            <div className="voice-hints">
              {VOICE_HINTS.map((hint) => (
                <button
                  key={hint}
                  type="button"
                  className="voice-hint-pill"
                  onClick={() =>
                    onSendMessage(hint.replace(/^Say:\s*/i, ""), true)
                  }
                >
                  <Mic size={12} aria-hidden="true" />
                  <span>{hint}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <article
              key={msg.id}
              className={`message message-${msg.role} ${msg.error ? "message-error" : ""}`}
            >
              <div className="message-meta">
                <span className="message-author">
                  {msg.role === "user"
                    ? "You"
                    : msg.role === "assistant"
                      ? "ChatWeb"
                      : "System"}
                </span>
                {msg.voiceMode && (
                  <span className="msg-badge msg-badge-voice">
                    <Mic size={10} aria-hidden="true" />
                    Voice
                  </span>
                )}
                {msg.provider && msg.role === "assistant" && (
                  <span className="msg-badge">
                    {formatProviderLabel(msg.provider)}
                  </span>
                )}
                {typeof msg.latencyMs === "number" && msg.latencyMs > 0 && (
                  <span className="msg-latency">{msg.latencyMs}ms</span>
                )}
              </div>

              <div className="message-body">
                {msg.content}
                {msg.streaming && (
                  <span className="stream-cursor" aria-label="Streaming" />
                )}
              </div>

              {msg.actions && msg.actions.length > 0 && (
                <div className="message-actions-list" aria-label="Page actions">
                  {msg.actions.map((action, idx) => (
                    <button
                      key={`${msg.id}-act-${idx}`}
                      type="button"
                      className="action-badge"
                      onClick={() => onActionClick(action)}
                      title={action.description || action.label || action.type}
                    >
                      <Navigation size={11} aria-hidden="true" />
                      <span>
                        {action.label ||
                          action.description ||
                          action.type.replace(/_/g, " ")}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {msg.citations && msg.citations.length > 0 && (
                <div className="message-citations" aria-label="Citations">
                  {msg.citations.map((citation, idx) => (
                    <button
                      key={`${msg.id}-cit-${idx}`}
                      type="button"
                      className="citation-pill"
                      onClick={() => onCitationClick(citation)}
                      title={citation.quote}
                    >
                      <Quote size={11} aria-hidden="true" />
                      <span className="citation-pill-label">
                        {citation.label ||
                          citation.heading ||
                          `Source ${idx + 1}`}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {msg.role === "assistant" && !msg.streaming && msg.content && (
                <div className="message-toolbar">
                  <button
                    type="button"
                    className="msg-tool-btn"
                    onClick={() => void handleCopy(msg.id, msg.content)}
                    aria-label="Copy response"
                  >
                    {copiedId === msg.id ? (
                      <>
                        <Check size={12} aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy size={12} aria-hidden="true" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                  {ttsSupported && (
                    <button
                      type="button"
                      className="msg-tool-btn"
                      onClick={() => onReadAloud(msg.content)}
                      aria-label="Read aloud"
                    >
                      <Volume2 size={12} aria-hidden="true" />
                      <span>Read aloud</span>
                    </button>
                  )}
                </div>
              )}

              {msg.suggestions && msg.suggestions.length > 0 && !msg.streaming && (
                <div className="followup-row">
                  {msg.suggestions.slice(0, 3).map((sug) => (
                    <button
                      key={sug}
                      type="button"
                      className="followup-chip"
                      onClick={() => onSendMessage(sug, false)}
                    >
                      {sug}
                    </button>
                  ))}
                </div>
              )}
            </article>
          ))
        )}
        <div ref={threadEndRef} />
      </div>

      <div className="quick-prompts" aria-label="Quick prompts">
        {activePrompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            className="quick-chip"
            disabled={isBusy}
            onClick={() => onSendMessage(prompt, false)}
          >
            {prompt}
          </button>
        ))}
      </div>

      <form className="chat-composer" onSubmit={handleSubmit}>
        <input
          type="text"
          className="composer-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask a question or type a command (e.g. “scroll to pricing”)…"
          aria-label="Ask ChatWeb a question"
        />
        {isBusy ? (
          <button
            type="button"
            className="composer-btn composer-stop"
            onClick={onStopStreaming}
            aria-label="Stop generating"
          >
            <Square size={15} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="submit"
            className="composer-btn"
            disabled={!input.trim()}
            aria-label="Send message"
          >
            <Send size={15} aria-hidden="true" />
          </button>
        )}
      </form>
    </section>
  );
}
