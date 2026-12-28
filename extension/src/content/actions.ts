import type { ActionExecutionResult, PageAction, VoiceHudState } from '../types';

const HIGHLIGHT_ATTR = 'data-chatweb-highlighted';
const HIGHLIGHT_STYLE_ID = 'chatweb-highlight-styles';
const HUD_HOST_ID = 'chatweb-hud-host';
const TOAST_HOST_ID = 'chatweb-toast-host';

const RISKY_TEXT_PATTERN =
  /\b(delete|remove|destroy|erase|drop|cancel subscription|unsubscribe|terminate|pay|payment|checkout|purchase|buy now|place order|confirm order|transfer|send money|wire|charge|authorize|reset account|deactivate)\b/i;

const HIGHLIGHT_FADE_MS = 6500;
let highlightTimer: ReturnType<typeof setTimeout> | null = null;
let hudVisible = false;
let hudState: VoiceHudState = 'idle';
let hudTranscript = '';
let hudMuted = false;
let hudEventCallback: ((event: 'stop' | 'toggle_mute' | 'toggle_listen' | 'close') => void) | null =
  null;

export function setVoiceHudCallback(
  cb: (event: 'stop' | 'toggle_mute' | 'toggle_listen' | 'close') => void
): void {
  hudEventCallback = cb;
}

/**
 * Determines whether clicking, focusing, or submitting the target element
 * could trigger a destructive, payment, password, or sensitive form action.
 */
export function isRiskyElement(el: Element, action?: PageAction): boolean {
  if (action?.requiresConfirm) return true;

  const tag = el.tagName.toUpperCase();
  const type = (el.getAttribute('type') || '').toLowerCase();

  // Password or credit card inputs
  if (type === 'password') return true;
  const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
  if (/cc-|current-password|new-password/.test(autocomplete)) return true;

  // Risky labels on buttons/links/inputs
  const label = [
    el.textContent || '',
    el.getAttribute('aria-label') || '',
    el.getAttribute('title') || '',
    el.getAttribute('value') || '',
    action?.label || '',
    action?.targetText || '',
  ]
    .join(' ')
    .trim();

  if (RISKY_TEXT_PATTERN.test(label)) return true;

  // Submit buttons inside forms that contain password or payment inputs
  if (
    (tag === 'BUTTON' && (type === 'submit' || !type)) ||
    (tag === 'INPUT' && type === 'submit')
  ) {
    const form = el.closest('form');
    if (form) {
      if (
        form.querySelector(
          'input[type="password"], input[autocomplete*="cc-"], input[name*="card" i], input[name*="cvv" i], input[name*="iban" i]'
        )
      ) {
        return true;
      }
      const formText = (form.getAttribute('action') || '') + ' ' + (form.getAttribute('id') || '');
      if (RISKY_TEXT_PATTERN.test(formText)) return true;
    }
  }

  return false;
}

function ensureHighlightStyles(doc: Document): void {
  if (doc.getElementById(HIGHLIGHT_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = HIGHLIGHT_STYLE_ID;
  style.textContent = `
    @keyframes chatwebPulse {
      0% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.72), 0 0 0 3px rgba(99, 102, 241, 0.5); }
      55% { box-shadow: 0 0 0 10px rgba(56, 189, 248, 0), 0 0 0 3px rgba(56, 189, 248, 0.85); }
      100% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0), 0 0 0 2px rgba(99, 102, 241, 0.45); }
    }
    [${HIGHLIGHT_ATTR}="true"] {
      outline: 2px solid #38bdf8 !important;
      outline-offset: 4px !important;
      border-radius: 6px !important;
      background-color: rgba(99, 102, 241, 0.14) !important;
      transition: background-color 0.4s ease, outline-color 0.4s ease !important;
      animation: chatwebPulse 1.8s ease-out 2 !important;
    }
  `;
  (doc.head || doc.documentElement).appendChild(style);
}

export function clearHighlights(doc: Document = document): number {
  if (highlightTimer) {
    clearTimeout(highlightTimer);
    highlightTimer = null;
  }
  const highlighted = Array.from(doc.querySelectorAll(`[${HIGHLIGHT_ATTR}="true"]`));
  for (const el of highlighted) {
    el.removeAttribute(HIGHLIGHT_ATTR);
  }
  return highlighted.length;
}

function findElementByText(doc: Document, text: string): Element | null {
  const needle = text.trim().toLowerCase();
  if (!needle) return null;

  const preferredSelectors = [
    'h1, h2, h3, h4, h5, h6',
    'button, a, [role="button"], [role="link"], label',
    'p, li, blockquote, td, th, figcaption, div, span',
  ];

  for (const sel of preferredSelectors) {
    let best: Element | null = null;
    let bestLen = Infinity;
    for (const el of Array.from(doc.querySelectorAll(sel))) {
      if (el.closest(`#${HUD_HOST_ID}, #${TOAST_HOST_ID}`)) continue;
      const content = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (!content || !content.includes(needle)) continue;
      if (content.length < bestLen) {
        best = el;
        bestLen = content.length;
      }
    }
    if (best) return best;
  }

  return null;
}

function resolveTarget(doc: Document, action: PageAction): Element | null {
  if (action.targetSelector) {
    try {
      const found = doc.querySelector(action.targetSelector);
      if (found) return found;
    } catch {
      // Invalid CSS selector — fall through to text search
    }
  }
  if (action.targetText) {
    const byText = findElementByText(doc, action.targetText);
    if (byText) return byText;
  }
  if (action.label) {
    return findElementByText(doc, action.label);
  }
  return null;
}

function highlightElement(doc: Document, el: Element): void {
  clearHighlights(doc);
  ensureHighlightStyles(doc);
  el.setAttribute(HIGHLIGHT_ATTR, 'true');

  highlightTimer = setTimeout(() => {
    el.removeAttribute(HIGHLIGHT_ATTR);
    highlightTimer = null;
  }, HIGHLIGHT_FADE_MS);
}

function smoothScrollTo(el: Element): void {
  if (typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
  }
}

export function showConfirmationToast(
  doc: Document,
  message: string,
  onConfirm: () => void,
  onCancel?: () => void
): void {
  const existing = doc.getElementById(TOAST_HOST_ID);
  if (existing) existing.remove();

  const host = doc.createElement('div');
  host.id = TOAST_HOST_ID;
  host.setAttribute('role', 'alertdialog');
  host.setAttribute('aria-live', 'assertive');
  host.style.cssText =
    'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483647;font-family:system-ui,-apple-system,sans-serif;';

  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      .card {
        display: flex;
        align-items: center;
        gap: 12px;
        max-width: min(460px, 92vw);
        padding: 12px 16px;
        border-radius: 14px;
        background: rgba(15, 23, 42, 0.96);
        color: #f8fafc;
        border: 1px solid rgba(251, 191, 36, 0.55);
        box-shadow: 0 20px 45px rgba(0, 0, 0, 0.45);
        backdrop-filter: blur(12px);
        font-size: 13px;
        line-height: 1.4;
      }
      .badge {
        flex-shrink: 0;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        background: rgba(251, 191, 36, 0.18);
        color: #fbbf24;
        font-weight: 700;
        font-size: 14px;
      }
      .msg {
        flex: 1;
        min-width: 0;
      }
      .actions {
        display: flex;
        gap: 8px;
        flex-shrink: 0;
      }
      button {
        border: none;
        border-radius: 8px;
        padding: 6px 12px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: opacity 0.15s ease, transform 0.1s ease;
      }
      button:hover { opacity: 0.9; }
      button:active { transform: scale(0.97); }
      .cancel {
        background: rgba(148, 163, 184, 0.2);
        color: #e2e8f0;
      }
      .confirm {
        background: linear-gradient(135deg, #f59e0b, #ef4444);
        color: #fff;
      }
    </style>
    <div class="card">
      <div class="badge">!</div>
      <div class="msg"></div>
      <div class="actions">
        <button class="cancel" type="button">Cancel</button>
        <button class="confirm" type="button">Confirm</button>
      </div>
    </div>
  `;

  // Use textContent to prevent any XSS
  const msgEl = shadow.querySelector('.msg');
  if (msgEl) msgEl.textContent = message;

  const cleanup = () => host.remove();
  shadow.querySelector('.cancel')?.addEventListener('click', () => {
    cleanup();
    onCancel?.();
  });
  shadow.querySelector('.confirm')?.addEventListener('click', () => {
    cleanup();
    onConfirm();
  });

  (doc.body || doc.documentElement).appendChild(host);
}

/**
 * Executes a single PageAction safely on the provided document.
 * Risky click/focus/input actions never auto-execute — they show a confirmation toast instead.
 */
export function executePageAction(
  action: PageAction,
  doc: Document = document,
  options: { skipScroll?: boolean } = {}
): ActionExecutionResult {
  const type = action.type;

  if (type === 'clear_highlights') {
    const count = clearHighlights(doc);
    return { ok: true, action: type, message: `Cleared ${count} highlight(s).` };
  }

  if (type === 'scroll') {
    const target = resolveTarget(doc, action);
    if (target) {
      if (!options.skipScroll) smoothScrollTo(target);
      highlightElement(doc, target);
      return {
        ok: true,
        action: type,
        message: `Scrolled to "${action.label || action.targetText || action.targetSelector}".`,
        selector: action.targetSelector,
      };
    }

    const win = doc.defaultView;
    const dir = (action.direction || action.targetText || 'down').toLowerCase();
    if (win && typeof win.scrollTo === 'function') {
      if (dir.includes('top')) {
        win.scrollTo({ top: 0, behavior: 'smooth' });
        return { ok: true, action: type, message: 'Scrolled to top.' };
      }
      if (dir.includes('bottom')) {
        const h = doc.documentElement?.scrollHeight || doc.body?.scrollHeight || 0;
        win.scrollTo({ top: h, behavior: 'smooth' });
        return { ok: true, action: type, message: 'Scrolled to bottom.' };
      }
      const delta = dir.includes('up') ? -Math.round((win.innerHeight || 700) * 0.75) : Math.round((win.innerHeight || 700) * 0.75);
      if (typeof win.scrollBy === 'function') {
        win.scrollBy({ top: delta, behavior: 'smooth' });
      }
      return {
        ok: true,
        action: type,
        message: dir.includes('up') ? 'Scrolled up.' : 'Scrolled down.',
      };
    }

    return { ok: false, action: type, message: 'Could not find scroll target on this page.' };
  }

  if (type === 'highlight') {
    const target = resolveTarget(doc, action);
    if (!target) {
      return { ok: false, action: type, message: 'Could not locate target text to highlight.' };
    }
    if (!options.skipScroll) smoothScrollTo(target);
    highlightElement(doc, target);
    return {
      ok: true,
      action: type,
      message: `Highlighted "${action.label || action.targetText || 'citation'}".`,
      selector: action.targetSelector,
    };
  }

  if (type === 'click') {
    const target = resolveTarget(doc, action);
    if (!target) {
      return { ok: false, action: type, message: 'Target element not found on page.' };
    }
    if (!options.skipScroll) smoothScrollTo(target);
    highlightElement(doc, target);

    if (isRiskyElement(target, action)) {
      const targetDesc =
        action.label ||
        action.targetText ||
        (target.textContent || '').trim().slice(0, 50) ||
        target.tagName.toLowerCase();
      showConfirmationToast(
        doc,
        `ChatWeb paused before clicking "${targetDesc}". Confirm to continue?`,
        () => {
          (target as HTMLElement).click();
        }
      );
      return {
        ok: true,
        action: type,
        pendingConfirm: true,
        message: `Confirmation required before clicking "${targetDesc}".`,
      };
    }

    (target as HTMLElement).click();
    return {
      ok: true,
      action: type,
      message: `Clicked "${action.label || action.targetText || target.tagName.toLowerCase()}".`,
    };
  }

  if (type === 'focus') {
    const target = resolveTarget(doc, action);
    if (!target) {
      return { ok: false, action: type, message: 'Target input not found.' };
    }
    if (!options.skipScroll) smoothScrollTo(target);
    highlightElement(doc, target);
    if (isRiskyElement(target, action)) {
      const desc = action.label || action.targetText || 'sensitive field';
      showConfirmationToast(doc, `Confirm focusing sensitive field "${desc}"?`, () => {
        (target as HTMLElement).focus();
      });
      return {
        ok: true,
        action: type,
        pendingConfirm: true,
        message: `Confirmation required before focusing "${desc}".`,
      };
    }
    (target as HTMLElement).focus();
    return { ok: true, action: type, message: `Focused "${action.label || 'element'}".` };
  }

  if (type === 'input') {
    const target = resolveTarget(doc, action);
    if (!target || !('value' in target)) {
      return { ok: false, action: type, message: 'Target input field not found.' };
    }
    if (!options.skipScroll) smoothScrollTo(target);
    highlightElement(doc, target);
    const input = target as HTMLInputElement | HTMLTextAreaElement;
    if (isRiskyElement(target, action)) {
      showConfirmationToast(
        doc,
        `ChatWeb paused before modifying "${action.label || input.name || 'field'}". Confirm?`,
        () => {
          input.value = action.value || '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      );
      return {
        ok: true,
        action: type,
        pendingConfirm: true,
        message: 'Confirmation required before modifying sensitive input.',
      };
    }
    input.value = action.value || '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, action: type, message: `Filled "${action.label || 'input'}".` };
  }

  if (type === 'navigate' && action.url) {
    if (!/^https?:\/\//i.test(action.url)) {
      return { ok: false, action: type, message: 'Blocked non-HTTP(S) navigation URL.' };
    }
    showConfirmationToast(doc, `Navigate to ${action.url}?`, () => {
      doc.location.href = action.url!;
    });
    return {
      ok: true,
      action: type,
      pendingConfirm: true,
      message: `Confirmation requested to navigate to ${action.url}.`,
    };
  }

  return {
    ok: true,
    action: type,
    message: `Delegated action "${type}" to side panel.`,
  };
}

function renderHudContent(shadow: ShadowRoot): void {
  const statusLabel: Record<VoiceHudState, string> = {
    idle: 'Ready',
    listening: 'Listening…',
    thinking: 'Thinking…',
    speaking: 'Speaking…',
    error: 'Error',
  };

  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      .pill {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 12px 8px 10px;
        border-radius: 999px;
        background: rgba(11, 15, 31, 0.92);
        color: #f8fafc;
        border: 1px solid rgba(129, 140, 248, 0.45);
        box-shadow: 0 18px 42px rgba(2, 6, 23, 0.55), 0 0 24px rgba(56, 189, 248, 0.16);
        backdrop-filter: blur(16px);
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        font-size: 13px;
        max-width: min(440px, 90vw);
        user-select: none;
      }
      .orb {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        flex-shrink: 0;
        border: none;
        cursor: pointer;
        background: radial-gradient(circle at 30% 30%, #7dd3fc, #6366f1 65%, #312e81);
        box-shadow: 0 0 14px rgba(56, 189, 248, 0.6);
        position: relative;
      }
      .orb.listening {
        animation: orbPulse 1.1s ease-in-out infinite;
        background: radial-gradient(circle at 30% 30%, #67e8f9, #06b6d4 55%, #4f46e5);
      }
      .orb.thinking {
        animation: orbSpin 1.2s linear infinite;
        background: conic-gradient(from 0deg, #38bdf8, #818cf8, #c084fc, #38bdf8);
      }
      .orb.speaking {
        animation: orbPulse 0.7s ease-in-out infinite;
        background: radial-gradient(circle at 30% 30%, #86efac, #10b981 60%, #4f46e5);
      }
      .orb.error {
        background: radial-gradient(circle at 30% 30%, #fca5a5, #ef4444);
      }
      @keyframes orbPulse {
        0%, 100% { transform: scale(1); box-shadow: 0 0 12px rgba(56, 189, 248, 0.6); }
        50% { transform: scale(1.12); box-shadow: 0 0 22px rgba(56, 189, 248, 0.95); }
      }
      @keyframes orbSpin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      .meta {
        display: flex;
        flex-direction: column;
        min-width: 110px;
        max-width: 240px;
        overflow: hidden;
      }
      .state {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: #7dd3fc;
      }
      .transcript {
        font-size: 12px;
        color: #e2e8f0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .controls {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .icon-btn {
        width: 26px;
        height: 26px;
        border-radius: 50%;
        border: 1px solid rgba(148, 163, 184, 0.25);
        background: rgba(30, 41, 59, 0.75);
        color: #e2e8f0;
        display: grid;
        place-items: center;
        cursor: pointer;
        font-size: 12px;
        padding: 0;
      }
      .icon-btn:hover {
        background: rgba(51, 65, 85, 0.95);
        border-color: rgba(125, 211, 252, 0.6);
      }
      .icon-btn.muted {
        color: #fca5a5;
        border-color: rgba(248, 113, 113, 0.5);
      }
    </style>
    <div class="pill" role="region" aria-label="ChatWeb Voice HUD">
      <button class="orb ${hudState}" type="button" title="Toggle listening" data-evt="toggle_listen" aria-label="Toggle voice listening"></button>
      <div class="meta">
        <span class="state"></span>
        <span class="transcript"></span>
      </div>
      <div class="controls">
        <button class="icon-btn" type="button" data-evt="stop" title="Stop speaking" aria-label="Stop">■</button>
        <button class="icon-btn ${hudMuted ? 'muted' : ''}" type="button" data-evt="toggle_mute" title="${hudMuted ? 'Unmute voice' : 'Mute voice'}" aria-label="Toggle mute">${hudMuted ? '✕' : '♪'}</button>
        <button class="icon-btn" type="button" data-evt="close" title="Hide Voice HUD (Alt+Shift+V)" aria-label="Close HUD">×</button>
      </div>
    </div>
  `;

  const stateEl = shadow.querySelector('.state');
  if (stateEl) stateEl.textContent = `ChatWeb · ${statusLabel[hudState]}`;
  const txEl = shadow.querySelector('.transcript');
  if (txEl) {
    txEl.textContent =
      hudTranscript || 'Press Alt+Shift+V or open side panel to talk';
  }

  for (const btn of Array.from(shadow.querySelectorAll('[data-evt]'))) {
    btn.addEventListener('click', () => {
      const evt = btn.getAttribute('data-evt') as
        | 'stop'
        | 'toggle_mute'
        | 'toggle_listen'
        | 'close';
      if (evt === 'close') {
        hideVoiceHud();
      } else if (evt === 'toggle_mute') {
        hudMuted = !hudMuted;
        renderHudContent(shadow);
      }
      hudEventCallback?.(evt);
    });
  }
}

export function showVoiceHud(doc: Document = document): void {
  let host = doc.getElementById(HUD_HOST_ID);
  if (!host) {
    host = doc.createElement('div');
    host.id = HUD_HOST_ID;
    host.style.cssText =
      'position:fixed;bottom:24px;right:24px;z-index:2147483646;';
    host.attachShadow({ mode: 'open' });
    (doc.body || doc.documentElement).appendChild(host);
  }
  if (host.shadowRoot) renderHudContent(host.shadowRoot);
  hudVisible = true;
}

export function hideVoiceHud(doc: Document = document): void {
  doc.getElementById(HUD_HOST_ID)?.remove();
  hudVisible = false;
}

export function toggleVoiceHud(
  forceVisible?: boolean,
  doc: Document = document
): boolean {
  const target = forceVisible !== undefined ? forceVisible : !hudVisible;
  if (target) showVoiceHud(doc);
  else hideVoiceHud(doc);
  return hudVisible;
}

export function updateVoiceHud(
  state: VoiceHudState,
  transcript?: string,
  muted?: boolean,
  doc: Document = document
): void {
  hudState = state;
  if (transcript !== undefined) hudTranscript = transcript;
  if (muted !== undefined) hudMuted = muted;
  const host = doc.getElementById(HUD_HOST_ID);
  if (host?.shadowRoot) {
    renderHudContent(host.shadowRoot);
  }
}
