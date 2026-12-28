import {
  Mic,
  MicOff,
  Radio,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { VoiceState } from "../types";

export interface VoiceOrbProps {
  state: VoiceState;
  audioLevel: number;
  sttSupported: boolean;
  ttsSupported: boolean;
  isListening: boolean;
  isSpeaking: boolean;
  continuous: boolean;
  autoSpeak: boolean;
  liveTranscript: string;
  voiceError: string | null;
  onToggleListen: () => void;
  onToggleContinuous: () => void;
  onToggleAutoSpeak: () => void;
  onStopSpeaking: () => void;
  onDismissError: () => void;
}

const STATE_LABELS: Record<VoiceState, string> = {
  idle: "Tap orb to speak",
  listening: "Listening…",
  thinking: "Thinking…",
  speaking: "Speaking response…",
  error: "Voice unavailable",
};

export function VoiceOrb({
  state,
  audioLevel,
  sttSupported,
  ttsSupported,
  isListening,
  isSpeaking,
  continuous,
  autoSpeak,
  liveTranscript,
  voiceError,
  onToggleListen,
  onToggleContinuous,
  onToggleAutoSpeak,
  onStopSpeaking,
  onDismissError,
}: VoiceOrbProps) {
  const effectiveLevel =
    audioLevel > 0.02
      ? audioLevel
      : state === "listening" || state === "speaking"
        ? 0.45
        : state === "thinking"
          ? 0.25
          : 0.05;

  const ringScale = 1 + effectiveLevel * 0.28;

  return (
    <div className={`voice-hero voice-state-${state}`}>
      <div className="voice-hero-row">
        <div className="orb-stage">
          <div
            className="orb-wave-ring orb-wave-outer"
            style={{ transform: `scale(${ringScale.toFixed(3)})` }}
            aria-hidden="true"
          />
          <div
            className="orb-wave-ring orb-wave-inner"
            style={{
              transform: `scale(${(1 + effectiveLevel * 0.16).toFixed(3)})`,
            }}
            aria-hidden="true"
          />
          <button
            type="button"
            className={`voice-orb-btn ${isListening ? "is-listening" : ""} ${isSpeaking ? "is-speaking" : ""}`}
            onClick={isSpeaking ? onStopSpeaking : onToggleListen}
            aria-label={
              isSpeaking
                ? "Stop speaking"
                : isListening
                  ? "Stop listening"
                  : "Push to talk"
            }
            title={
              !sttSupported
                ? "Speech recognition unavailable in this browser — use text input below"
                : isSpeaking
                  ? "Barge in / stop speaking"
                  : isListening
                    ? "Stop listening"
                    : "Push to talk"
            }
          >
            {isSpeaking ? (
              <Square size={20} aria-hidden="true" />
            ) : isListening ? (
              <MicOff size={22} aria-hidden="true" />
            ) : (
              <Mic size={22} aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="voice-meta">
          <div className="voice-status-line">
            <span className="voice-state-label">{STATE_LABELS[state]}</span>
            <span className="voice-waveform" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((idx) => (
                <span
                  key={idx}
                  className="wave-bar"
                  style={{
                    height: `${Math.max(4, Math.round(6 + effectiveLevel * (idx % 2 === 0 ? 18 : 12)))}px`,
                  }}
                />
              ))}
            </span>
          </div>

          {liveTranscript ? (
            <p className="live-transcript" aria-live="polite">
              “{liveTranscript}”
            </p>
          ) : (
            <p className="voice-subtitle">
              {sttSupported
                ? "Ask questions, scroll sections, or read passages aloud."
                : "Voice STT not supported in this browser — text chat & TTS work seamlessly."}
            </p>
          )}

          <div className="voice-controls-row">
            <button
              type="button"
              className={`chip-toggle ${continuous ? "active" : ""}`}
              onClick={onToggleContinuous}
              aria-pressed={continuous}
              title="Toggle continuous hands-free listening"
            >
              <Radio size={13} aria-hidden="true" />
              <span>Hands-Free</span>
            </button>

            <button
              type="button"
              className={`chip-toggle ${autoSpeak ? "active" : ""}`}
              onClick={onToggleAutoSpeak}
              aria-pressed={autoSpeak}
              disabled={!ttsSupported}
              title="Toggle automatic spoken replies"
            >
              {autoSpeak ? (
                <Volume2 size={13} aria-hidden="true" />
              ) : (
                <VolumeX size={13} aria-hidden="true" />
              )}
              <span>Auto-Speak</span>
            </button>

            {isSpeaking && (
              <button
                type="button"
                className="chip-toggle chip-danger"
                onClick={onStopSpeaking}
              >
                <Square size={11} aria-hidden="true" />
                <span>Stop</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {voiceError && (
        <div className="voice-error-bar" role="status">
          <span>{voiceError}</span>
          <button
            type="button"
            className="alert-dismiss"
            onClick={onDismissError}
            aria-label="Dismiss voice notice"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
