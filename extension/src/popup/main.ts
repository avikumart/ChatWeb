import { ChatWebApiClient } from '../api/client';
import {
  getActiveTab,
  isInjectableUrl,
  loadSettings,
  sendMessageToTab,
  setPendingPrompt,
} from '../shared/storage';

const statusPill = document.getElementById('status-pill') as HTMLSpanElement;
const statusLabel = document.getElementById('status-label') as HTMLSpanElement;
const backendLabel = document.getElementById('backend-label') as HTMLSpanElement;
const btnOpenPanel = document.getElementById('btn-open-panel') as HTMLButtonElement;
const btnToggleHud = document.getElementById('btn-toggle-hud') as HTMLButtonElement;
const btnSummarize = document.getElementById('btn-summarize') as HTMLButtonElement;

async function openSidePanel(): Promise<void> {
  const tab = await getActiveTab();
  try {
    if (chrome.sidePanel?.open) {
      if (tab?.id !== undefined) {
        await chrome.sidePanel.open({ tabId: tab.id });
      } else if (tab?.windowId !== undefined) {
        await chrome.sidePanel.open({ windowId: tab.windowId });
      }
      window.close();
      return;
    }
  } catch {
    // Fallback below
  }
  // Open sidepanel page in a new tab if browser doesn't support chrome.sidePanel
  await chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') });
  window.close();
}

async function init(): Promise<void> {
  const settings = await loadSettings();
  backendLabel.textContent = settings.backendUrl;

  const client = new ChatWebApiClient(settings);
  try {
    const health = await client.health();
    statusPill.classList.remove('offline');
    statusPill.classList.add('online');
    statusLabel.textContent = health.aiProvider || 'Online';
  } catch {
    statusPill.classList.remove('online');
    statusPill.classList.add('offline');
    statusLabel.textContent = 'Offline';
  }

  btnOpenPanel.addEventListener('click', () => {
    void openSidePanel();
  });

  btnToggleHud.addEventListener('click', async () => {
    const tab = await getActiveTab();
    if (tab?.id && isInjectableUrl(tab.url)) {
      await sendMessageToTab(tab.id, { type: 'TOGGLE_VOICE_HUD' });
    }
    window.close();
  });

  btnSummarize.addEventListener('click', async () => {
    await setPendingPrompt('Summarize this page concisely in bullet points.', 'popup');
    await openSidePanel();
  });
}

void init();
