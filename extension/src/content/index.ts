import type { ExtensionMessage } from '../types';
import {
  clearHighlights,
  executePageAction,
  setVoiceHudCallback,
  toggleVoiceHud,
  updateVoiceHud,
} from './actions';
import { extractPageContext } from './extractor';

declare global {
  interface Window {
    __CHATWEB_CONTENT_LOADED__?: boolean;
  }
}

// Guard against duplicate script injection via chrome.scripting.executeScript
if (!window.__CHATWEB_CONTENT_LOADED__) {
  window.__CHATWEB_CONTENT_LOADED__ = true;

  setVoiceHudCallback((event) => {
    try {
      chrome.runtime.sendMessage({ type: 'VOICE_HUD_EVENT', event }).catch(() => {
        // Side panel / background may not have an active listener
      });
    } catch {
      // Extension context invalidated on reload
    }
  });

  chrome.runtime.onMessage.addListener(
    (message: ExtensionMessage, _sender, sendResponse) => {
      switch (message?.type) {
        case 'EXTRACT_PAGE': {
          try {
            const page = extractPageContext(document, { url: window.location.href });
            sendResponse({ ok: true, page });
          } catch (err) {
            sendResponse({
              ok: false,
              error: err instanceof Error ? err.message : 'Failed to extract page.',
            });
          }
          return false;
        }

        case 'EXECUTE_ACTION': {
          try {
            const result = executePageAction(message.action, document);
            sendResponse(result);
          } catch (err) {
            sendResponse({
              ok: false,
              action: message.action?.type || 'unknown',
              message: err instanceof Error ? err.message : 'Action execution failed.',
            });
          }
          return false;
        }

        case 'CLEAR_HIGHLIGHTS': {
          const count = clearHighlights(document);
          sendResponse({ ok: true, count });
          return false;
        }

        case 'TOGGLE_VOICE_HUD': {
          const visible = toggleVoiceHud(message.visible, document);
          sendResponse({ ok: true, visible });
          return false;
        }

        case 'UPDATE_VOICE_HUD': {
          updateVoiceHud(message.state, message.transcript, message.muted, document);
          sendResponse({ ok: true });
          return false;
        }

        case 'GET_SELECTION': {
          const selection = window.getSelection?.()?.toString?.()?.trim() || '';
          sendResponse({ ok: true, selection });
          return false;
        }

        default:
          return false;
      }
    }
  );
}
