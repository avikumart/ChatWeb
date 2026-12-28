import { useEffect, useState } from "react";
import {
  Eye,
  EyeOff,
  KeyRound,
  Moon,
  Sun,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import type { AIProvider, AppSettings } from "../types";

export interface SettingsDrawerProps {
  open: boolean;
  settings: AppSettings;
  voices: SpeechSynthesisVoice[];
  ttsSupported: boolean;
  onUpdate: (patch: Partial<AppSettings>) => void;
  onTestVoice: () => void;
  onClose: () => void;
}

const PROVIDERS: Array<{ value: AIProvider; label: string; desc: string }> = [
  {
    value: "auto",
    label: "Auto",
    desc: "Uses server Gemini/OpenAI if configured, else Local Grounded.",
  },
  {
    value: "gemini",
    label: "Gemini",
    desc: "Google Gemini API (uses server key or your BYOK key).",
  },
  {
    value: "openai",
    label: "OpenAI",
    desc: "OpenAI Chat API (uses server key or your BYOK key).",
  },
  {
    value: "local",
    label: "Local Grounded",
    desc: "Zero-key extractive Q&A & summarization engine.",
  },
];

export function SettingsDrawer({
  open,
  settings,
  voices,
  ttsSupported,
  onUpdate,
  onTestVoice,
  onClose,
}: SettingsDrawerProps) {
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-drawer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="drawer-panel">
        <div className="drawer-header">
          <h2 id="settings-drawer-title">Settings</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close settings"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="drawer-content">
          <div className="setting-group">
            <label className="setting-label" htmlFor="provider-select">
              AI Provider
            </label>
            <select
              id="provider-select"
              className="text-input"
              value={settings.provider}
              onChange={(e) =>
                onUpdate({ provider: e.target.value as AIProvider })
              }
            >
              {PROVIDERS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
            <p className="setting-help">
              {PROVIDERS.find((p) => p.value === settings.provider)?.desc}
            </p>
          </div>

          <div className="setting-group">
            <label className="setting-label" htmlFor="byok-input">
              <KeyRound size={13} aria-hidden="true" />
              <span>Optional BYOK API Key</span>
            </label>
            <div className="key-input-wrap">
              <input
                id="byok-input"
                type={showKey ? "text" : "password"}
                className="text-input"
                value={settings.apiKey}
                onChange={(e) => onUpdate({ apiKey: e.target.value })}
                placeholder="Paste Gemini or OpenAI key…"
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? "Hide API key" : "Show API key"}
              >
                {showKey ? (
                  <EyeOff size={14} aria-hidden="true" />
                ) : (
                  <Eye size={14} aria-hidden="true" />
                )}
              </button>
              {settings.apiKey && (
                <button
                  type="button"
                  className="icon-btn icon-btn-sm"
                  onClick={() => onUpdate({ apiKey: "" })}
                  aria-label="Clear API key"
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              )}
            </div>
            <p className="setting-help">
              Stored only in your browser localStorage &amp; forwarded over
              HTTPS for your request. Never written to server logs.
            </p>
          </div>

          <div className="setting-group">
            <label className="setting-label" htmlFor="tts-voice-select">
              <Volume2 size={13} aria-hidden="true" />
              <span>Voice (Text-to-Speech)</span>
            </label>
            <select
              id="tts-voice-select"
              className="text-input"
              value={settings.ttsVoice}
              disabled={!ttsSupported}
              onChange={(e) => onUpdate({ ttsVoice: e.target.value })}
            >
              <option value="">System Default</option>
              {voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
            <div className="slider-row">
              <label htmlFor="tts-rate-slider" className="muted-hint">
                Speed: {settings.ttsRate.toFixed(1)}×
              </label>
              <input
                id="tts-rate-slider"
                type="range"
                min={0.7}
                max={1.8}
                step={0.1}
                value={settings.ttsRate}
                disabled={!ttsSupported}
                onChange={(e) =>
                  onUpdate({ ttsRate: Number(e.target.value) })
                }
              />
            </div>
            {ttsSupported && (
              <button
                type="button"
                className="ghost-btn"
                onClick={onTestVoice}
              >
                <Volume2 size={13} aria-hidden="true" />
                <span>Preview Voice</span>
              </button>
            )}
          </div>

          <div className="setting-group setting-toggle-row">
            <div>
              <span className="setting-label">Auto-Speak Replies</span>
              <p className="setting-help">
                Read assistant answers aloud automatically.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.autoSpeak}
              className={`switch-btn ${settings.autoSpeak ? "on" : ""}`}
              onClick={() => onUpdate({ autoSpeak: !settings.autoSpeak })}
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="setting-group setting-toggle-row">
            <div>
              <span className="setting-label">Continuous Hands-Free</span>
              <p className="setting-help">
                Keep listening after each spoken turn.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.continuousVoice}
              className={`switch-btn ${settings.continuousVoice ? "on" : ""}`}
              onClick={() =>
                onUpdate({ continuousVoice: !settings.continuousVoice })
              }
            >
              <span className="switch-thumb" />
            </button>
          </div>

          <div className="setting-group">
            <span className="setting-label">Appearance</span>
            <div className="theme-segmented">
              <button
                type="button"
                className={`theme-opt ${settings.theme === "dark" ? "active" : ""}`}
                onClick={() => onUpdate({ theme: "dark" })}
              >
                <Moon size={14} aria-hidden="true" />
                <span>Dark</span>
              </button>
              <button
                type="button"
                className={`theme-opt ${settings.theme === "light" ? "active" : ""}`}
                onClick={() => onUpdate({ theme: "light" })}
              >
                <Sun size={14} aria-hidden="true" />
                <span>Light</span>
              </button>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
