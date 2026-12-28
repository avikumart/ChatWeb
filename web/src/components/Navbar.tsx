import {
  Moon,
  Puzzle,
  Settings,
  Sun,
  Wifi,
  WifiOff,
  Sparkles,
} from "lucide-react";
import type { HealthResponse, ThemeMode } from "../types";

export interface NavbarProps {
  health: HealthResponse | null;
  healthLoading: boolean;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenExtension: () => void;
  onOpenSettings: () => void;
}

export function formatProviderLabel(provider?: string): string {
  if (!provider) return "Connecting…";
  const normalized = provider.toLowerCase();
  if (normalized.includes("gemini")) return "Gemini";
  if (normalized.includes("openai")) return "OpenAI";
  if (normalized.includes("local")) return "Local Grounded";
  return provider;
}

export function Navbar({
  health,
  healthLoading,
  theme,
  onToggleTheme,
  onOpenExtension,
  onOpenSettings,
}: NavbarProps) {
  const isOnline = health?.status === "ok";
  const providerLabel = isOnline
    ? formatProviderLabel(health.aiProvider)
    : healthLoading
      ? "Checking…"
      : "Offline";

  return (
    <header className="navbar" role="banner">
      <div className="navbar-brand">
        <div className="brand-orb" aria-hidden="true">
          <span className="brand-orb-core" />
          <span className="brand-orb-ring" />
        </div>
        <div className="brand-text">
          <div className="brand-title-row">
            <span className="brand-name">ChatWeb</span>
            <span className="brand-pill">
              <Sparkles size={11} aria-hidden="true" />
              Voice Studio
            </span>
          </div>
          <span className="brand-tagline">Talk to Any Website</span>
        </div>
      </div>

      <div className="navbar-actions">
        <div
          className={`status-badge ${isOnline ? "status-online" : healthLoading ? "status-loading" : "status-offline"}`}
          role="status"
          aria-live="polite"
          title={
            isOnline
              ? `Backend v${health.version} • AI Provider: ${providerLabel}`
              : "Backend connection status"
          }
        >
          <span className="status-dot" aria-hidden="true" />
          {isOnline ? (
            <Wifi size={13} aria-hidden="true" />
          ) : (
            <WifiOff size={13} aria-hidden="true" />
          )}
          <span className="status-label">{providerLabel}</span>
        </div>

        <button
          type="button"
          className="nav-btn nav-btn-accent"
          onClick={onOpenExtension}
          aria-label="Install Browser Extension"
        >
          <Puzzle size={15} aria-hidden="true" />
          <span className="nav-btn-text">Extension</span>
        </button>

        <button
          type="button"
          className="icon-btn"
          onClick={onToggleTheme}
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
          title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
        >
          {theme === "dark" ? (
            <Sun size={16} aria-hidden="true" />
          ) : (
            <Moon size={16} aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          className="icon-btn"
          onClick={onOpenSettings}
          aria-label="Open Settings"
          title="Settings"
        >
          <Settings size={16} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
