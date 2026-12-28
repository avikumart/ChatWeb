import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import {
  clearHighlights,
  executePageAction,
  isRiskyElement,
  toggleVoiceHud,
  updateVoiceHud,
} from '../src/content/actions';

describe('actions safety guard and highlights', () => {
  it('blocks auto-click on destructive or payment actions and shows confirmation toast', () => {
    const dom = new JSDOM(`
      <html><body>
        <button id="delete-btn" type="button">Delete Account</button>
        <form action="/checkout">
          <input type="password" name="pwd" />
          <button id="pay-btn" type="submit">Continue</button>
        </form>
      </body></html>
    `);
    const doc = dom.window.document;
    const deleteBtn = doc.getElementById('delete-btn')!;
    const clickSpy = vi.fn();
    deleteBtn.addEventListener('click', clickSpy);

    expect(isRiskyElement(deleteBtn)).toBe(true);
    expect(isRiskyElement(doc.getElementById('pay-btn')!)).toBe(true);

    const res = executePageAction(
      { type: 'click', targetSelector: '#delete-btn', label: 'Delete Account' },
      doc,
      { skipScroll: true }
    );

    expect(res.ok).toBe(true);
    expect(res.pendingConfirm).toBe(true);
    expect(clickSpy).not.toHaveBeenCalled();

    const toast = doc.getElementById('chatweb-toast-host');
    expect(toast).not.toBeNull();
    expect(toast?.shadowRoot?.textContent).toContain('Delete Account');

    // Explicit Cancel does not click target
    (toast?.shadowRoot?.querySelector('.cancel') as HTMLButtonElement).click();
    expect(clickSpy).not.toHaveBeenCalled();
    expect(doc.getElementById('chatweb-toast-host')).toBeNull();
  });

  it('requires confirmation whenever requiresConfirm is true even on safe buttons', () => {
    const dom = new JSDOM(`<html><body><button id="ok">Next</button></body></html>`);
    const doc = dom.window.document;
    const spy = vi.fn();
    doc.getElementById('ok')!.addEventListener('click', spy);

    const res = executePageAction(
      { type: 'click', targetSelector: '#ok', requiresConfirm: true },
      doc,
      { skipScroll: true }
    );
    expect(res.pendingConfirm).toBe(true);
    expect(spy).not.toHaveBeenCalled();

    const confirmBtn = doc
      .getElementById('chatweb-toast-host')
      ?.shadowRoot?.querySelector('.confirm') as HTMLButtonElement;
    confirmBtn.click();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('executes safe non-destructive click immediately', () => {
    const dom = new JSDOM(`<html><body><button id="tab">Show Details</button></body></html>`);
    const doc = dom.window.document;
    const spy = vi.fn();
    doc.getElementById('tab')!.addEventListener('click', spy);

    const res = executePageAction(
      { type: 'click', targetSelector: '#tab', label: 'Show Details' },
      doc,
      { skipScroll: true }
    );
    expect(res.ok).toBe(true);
    expect(res.pendingConfirm).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('highlights and clears highlights cleanly', () => {
    const dom = new JSDOM(`<html><body><h2 id="pricing">Pricing Plans</h2></body></html>`);
    const doc = dom.window.document;

    const hl = executePageAction(
      { type: 'highlight', targetSelector: '#pricing', label: 'Pricing Plans' },
      doc,
      { skipScroll: true }
    );
    expect(hl.ok).toBe(true);
    expect(doc.getElementById('pricing')?.getAttribute('data-chatweb-highlighted')).toBe('true');

    const cleared = clearHighlights(doc);
    expect(cleared).toBe(1);
    expect(doc.getElementById('pricing')?.getAttribute('data-chatweb-highlighted')).toBeNull();
  });

  it('toggles and updates Shadow DOM floating Voice HUD', () => {
    const dom = new JSDOM(`<html><body><p>Hello world</p></body></html>`);
    const doc = dom.window.document;

    const shown = toggleVoiceHud(true, doc);
    expect(shown).toBe(true);
    const host = doc.getElementById('chatweb-hud-host');
    expect(host?.shadowRoot).not.toBeNull();

    updateVoiceHud('listening', 'Scroll to pricing', false, doc);
    expect(host?.shadowRoot?.textContent).toContain('Scroll to pricing');
    expect(host?.shadowRoot?.textContent).toContain('Listening');

    const hidden = toggleVoiceHud(false, doc);
    expect(hidden).toBe(false);
    expect(doc.getElementById('chatweb-hud-host')).toBeNull();
  });
});
