import { DEFAULT_SETTINGS, type ExtensionSettings } from '../types';

const SETTINGS_KEY = 'chatweb_settings';
const PENDING_PROMPT_KEY = 'chatweb_pending_prompt';

export async function loadSettings(): Promise<ExtensionSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
    return { ...DEFAULT_SETTINGS };
  }
  const result = await chrome.storage.sync.get(SETTINGS_KEY);
  const stored = (result?.[SETTINGS_KEY] || {}) as Partial<ExtensionSettings>;
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    backendUrl: normalizeBackendUrl(stored.backendUrl || DEFAULT_SETTINGS.backendUrl),
  };
}

export async function saveSettings(
  partial: Partial<ExtensionSettings>
): Promise<ExtensionSettings> {
  const current = await loadSettings();
  const next: ExtensionSettings = {
    ...current,
    ...partial,
    backendUrl: normalizeBackendUrl(
      partial.backendUrl !== undefined ? partial.backendUrl : current.backendUrl
    ),
  };
  if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
    await chrome.storage.sync.set({ [SETTINGS_KEY]: next });
  }
  return next;
}

export function normalizeBackendUrl(url: string): string {
  const trimmed = (url || '').trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_SETTINGS.backendUrl;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export async function setPendingPrompt(prompt: string, source = 'popup'): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) return;
  await chrome.storage.session.set({
    [PENDING_PROMPT_KEY]: { prompt, source, ts: Date.now() },
  });
}

export async function consumePendingPrompt(): Promise<{
  prompt: string;
  source: string;
} | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) return null;
  const res = await chrome.storage.session.get(PENDING_PROMPT_KEY);
  const item = res?.[PENDING_PROMPT_KEY] as
    | { prompt: string; source: string; ts: number }
    | undefined;
  if (!item) return null;
  await chrome.storage.session.remove(PENDING_PROMPT_KEY);
  // Ignore stale prompts older than 30 seconds
  if (Date.now() - item.ts > 30_000) return null;
  return { prompt: item.prompt, source: item.source };
}

export function isInjectableUrl(url?: string): boolean {
  if (!url) return false;
  return /^https?:\/\//i.test(url);
}

export async function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

export async function ensureContentScript(tabId: number): Promise<boolean> {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
    return true;
  } catch {
    return false;
  }
}

export async function sendMessageToTab<T = unknown>(
  tabId: number,
  message: unknown
): Promise<T | null> {
  try {
    return (await chrome.tabs.sendMessage(tabId, message)) as T;
  } catch {
    // Content script not injected yet; inject and retry once
    const injected = await ensureContentScript(tabId);
    if (!injected) return null;
    try {
      return (await chrome.tabs.sendMessage(tabId, message)) as T;
    } catch {
      return null;
    }
  }
}
