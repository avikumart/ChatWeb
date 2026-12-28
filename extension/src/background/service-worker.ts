import {
  consumePendingPrompt,
  ensureContentScript,
  isInjectableUrl,
  loadSettings,
  saveSettings,
  sendMessageToTab,
  setPendingPrompt,
} from '../shared/storage';
import type { ExtensionMessage } from '../types';

const CONTEXT_MENU_ID = 'chatweb-ask-selection';

function createContextMenu(): void {
  chrome.contextMenus?.removeAll(() => {
    chrome.contextMenus?.create({
      id: CONTEXT_MENU_ID,
      title: 'Ask ChatWeb about "%s"',
      contexts: ['selection'],
    });
  });
}

async function openSidePanelForTab(tab: chrome.tabs.Tab | undefined): Promise<void> {
  try {
    if (chrome.sidePanel?.open) {
      if (tab?.id !== undefined) {
        await chrome.sidePanel.open({ tabId: tab.id });
      } else if (tab?.windowId !== undefined) {
        await chrome.sidePanel.open({ windowId: tab.windowId });
      }
    }
  } catch {
    // Firefox / older Chromium fallback handled gracefully
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  // Persist default settings if none exist yet
  const settings = await loadSettings();
  await saveSettings(settings);
  createContextMenu();

  // Keep popup action working by default; users can also open Side Panel from popup/context menu
  if (chrome.sidePanel?.setPanelBehavior) {
    try {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    } catch {
      // Ignore on unsupported browsers
    }
  }
});

chrome.runtime.onStartup?.addListener(() => {
  createContextMenu();
});

chrome.contextMenus?.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !info.selectionText) return;
  const selection = info.selectionText.trim().slice(0, 600);
  const prompt = `Explain and give context for this selected passage from the page:\n\n"${selection}"`;
  await setPendingPrompt(prompt, 'context_menu');
  await openSidePanelForTab(tab);
  // Notify side panel if already open
  chrome.runtime
    .sendMessage({ type: 'OPEN_SIDEPANEL_WITH_PROMPT', prompt, source: 'context_menu' })
    .catch(() => {});
});

chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== 'toggle-voice-hud') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !isInjectableUrl(tab.url)) return;

  await ensureContentScript(tab.id);
  await sendMessageToTab(tab.id, { type: 'TOGGLE_VOICE_HUD' });
});

chrome.runtime.onMessage.addListener(
  (message: ExtensionMessage, _sender, sendResponse) => {
    if (message?.type === 'GET_SETTINGS') {
      loadSettings()
        .then((settings) => sendResponse({ ok: true, settings }))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : 'Error' })
        );
      return true;
    }

    if (message?.type === 'SAVE_SETTINGS') {
      saveSettings(message.settings || {})
        .then((settings) => sendResponse({ ok: true, settings }))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : 'Error' })
        );
      return true;
    }

    if (message?.type === 'GET_PENDING_PROMPT') {
      consumePendingPrompt()
        .then((pending) => sendResponse({ ok: true, pending }))
        .catch(() => sendResponse({ ok: true, pending: null }));
      return true;
    }

    if (message?.type === 'OPEN_SIDEPANEL_WITH_PROMPT') {
      setPendingPrompt(message.prompt, message.source || 'popup')
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    return false;
  }
);
