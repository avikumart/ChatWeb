import type { PageChunk, PageContext, PageElement, PageElementType } from '../types';

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'PATH',
  'CANVAS',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'HEAD',
  'META',
  'LINK',
  'PARAM',
  'SOURCE',
  'TRACK',
]);

const BOILERPLATE_TAGS = new Set(['NAV', 'FOOTER', 'ASIDE']);

const AD_CLASS_OR_ID_PATTERN =
  /(?:^|[\s_-])(ad|ads|advert|advertisement|adunit|banner-ad|sponsored|cookie-banner|cookie-notice|popup-overlay|chatweb-hud-host|chatweb-toast-host)(?:$|[\s_-])/i;

const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const CONTENT_BLOCK_TAGS = new Set([
  'P',
  'LI',
  'BLOCKQUOTE',
  'PRE',
  'TD',
  'TH',
  'DD',
  'DT',
  'FIGCAPTION',
  'CODE',
]);

const MAX_CHUNK_CHARS = 1200;
const MIN_CHUNK_CHARS = 18;
const MAX_CHUNKS = 80;
const MAX_ELEMENTS = 120;

export interface ExtractOptions {
  url?: string;
  maxChunks?: number;
  maxElements?: number;
  tagDom?: boolean;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function isHiddenElement(el: Element): boolean {
  if (el.hasAttribute('hidden')) return true;
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if (el.id === 'chatweb-hud-host' || el.id === 'chatweb-toast-host') return true;

  const htmlEl = el as HTMLElement;
  const styleAttr = (el.getAttribute('style') || '').toLowerCase();
  if (/display\s*:\s*none|visibility\s*:\s*hidden/.test(styleAttr)) {
    return true;
  }

  // Safely check computed styles in both browsers and jsdom
  const view = el.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === 'function') {
    const style = view.getComputedStyle(htmlEl);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.opacity === '0'
    ) {
      return true;
    }
  }

  return false;
}

function isAdOrBoilerplate(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (SKIP_TAGS.has(tag)) return true;
  if (el.hasAttribute('data-ad') || el.hasAttribute('data-ad-slot')) return true;
  if (el.getAttribute('role') === 'banner' && tag === 'ASIDE') return true;

  const classAndId = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`;
  if (classAndId.trim() && AD_CLASS_OR_ID_PATTERN.test(classAndId)) {
    return true;
  }

  // Skip nav/footer/aside unless they hold the primary content
  if (BOILERPLATE_TAGS.has(tag)) {
    return true;
  }

  return false;
}

function shouldSkipSubtree(el: Element): boolean {
  return isHiddenElement(el) || isAdOrBoilerplate(el);
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function assignSelector(el: Element, chatwebId: string, tagDom: boolean): string {
  if (tagDom) {
    el.setAttribute('data-chatweb-id', chatwebId);
    return `[data-chatweb-id="${escapeAttrValue(chatwebId)}"]`;
  }
  const existing = el.getAttribute('data-chatweb-id');
  if (existing) {
    return `[data-chatweb-id="${escapeAttrValue(existing)}"]`;
  }
  if (el.id) {
    return `#${el.id.replace(/([^a-zA-Z0-9_-])/g, '\\$1')}`;
  }
  return `[data-chatweb-id="${escapeAttrValue(chatwebId)}"]`;
}

function findContentRoot(doc: Document): Element {
  const candidates = [
    doc.querySelector('main'),
    doc.querySelector('article'),
    doc.querySelector('[role="main"]'),
    doc.body,
  ].filter((n): n is Element => Boolean(n));

  for (const candidate of candidates) {
    const textLen = normalizeWhitespace(candidate.textContent || '').length;
    if (textLen >= 100) return candidate;
  }

  return doc.body || doc.documentElement;
}

function getDirectCleanText(el: Element): string {
  let out = '';
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 3 /* TEXT_NODE */) {
      out += ` ${node.nodeValue || ''}`;
    } else if (node.nodeType === 1 /* ELEMENT_NODE */) {
      const child = node as Element;
      if (SKIP_TAGS.has(child.tagName.toUpperCase()) || isHiddenElement(child)) {
        continue;
      }
      if (AD_CLASS_OR_ID_PATTERN.test(`${child.id} ${typeof child.className === 'string' ? child.className : ''}`)) {
        continue;
      }
      out += ` ${getDirectCleanText(child)}`;
    }
  }
  return normalizeWhitespace(out);
}

function getAccessibleLabel(el: Element, doc: Document): string {
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel && normalizeWhitespace(ariaLabel)) {
    return normalizeWhitespace(ariaLabel);
  }

  const ariaLabelledBy = el.getAttribute('aria-labelledby');
  if (ariaLabelledBy) {
    const labelled = doc.getElementById(ariaLabelledBy.split(/\s+/)[0]);
    if (labelled) {
      const txt = normalizeWhitespace(labelled.textContent || '');
      if (txt) return txt;
    }
  }

  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    const id = el.getAttribute('id');
    if (id) {
      const labelEl = doc.querySelector(`label[for="${escapeAttrValue(id)}"]`);
      if (labelEl) {
        const txt = normalizeWhitespace(labelEl.textContent || '');
        if (txt) return txt;
      }
    }
    const parentLabel = el.closest('label');
    if (parentLabel) {
      const txt = normalizeWhitespace(parentLabel.textContent || '');
      if (txt) return txt;
    }
    const placeholder = el.getAttribute('placeholder');
    if (placeholder && normalizeWhitespace(placeholder)) {
      return normalizeWhitespace(placeholder);
    }
    const name = el.getAttribute('name');
    if (name && normalizeWhitespace(name)) {
      return normalizeWhitespace(name);
    }
  }

  const title = el.getAttribute('title');
  if (title && normalizeWhitespace(title)) {
    return normalizeWhitespace(title);
  }

  const text = normalizeWhitespace(el.textContent || '');
  if (text) return text.slice(0, 120);

  const imgAlt = el.querySelector('img[alt]')?.getAttribute('alt');
  if (imgAlt && normalizeWhitespace(imgAlt)) {
    return normalizeWhitespace(imgAlt);
  }

  return el.tagName.toLowerCase();
}

function splitLongText(text: string, maxLen: number): string[] {
  if (text.length <= maxLen) return [text];
  const parts: string[] = [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  let buf = '';
  for (const sentence of sentences) {
    if (!sentence) continue;
    if (buf.length + sentence.length + 1 > maxLen && buf.length > 0) {
      parts.push(buf.trim());
      buf = sentence;
    } else {
      buf = buf ? `${buf} ${sentence}` : sentence;
    }
  }
  if (buf.trim()) {
    // Hard split single gigantic sentence if needed
    let rem = buf.trim();
    while (rem.length > maxLen) {
      parts.push(rem.slice(0, maxLen));
      rem = rem.slice(maxLen).trim();
    }
    if (rem) parts.push(rem);
  }
  return parts;
}

function mapElementType(tag: string, role?: string | null): PageElementType {
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'a' || role === 'link') return 'link';
  if (tag === 'button' || role === 'button') return 'button';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return 'input';
  if (tag === 'section' || tag === 'article') return 'section';
  return 'text';
}

function countWords(text: string): number {
  return text ? text.split(/\s+/).filter(Boolean).length : 0;
}

/**
 * Pure DOM readability extractor. Safe to call in Chrome content scripts and Node/jsdom.
 */
export function extractPageContext(
  doc: Document,
  options: ExtractOptions = {}
): PageContext {
  const tagDom = options.tagDom !== false;
  const maxChunks = options.maxChunks ?? MAX_CHUNKS;
  const maxElements = options.maxElements ?? MAX_ELEMENTS;
  const url = options.url || doc.location?.href || 'about:blank';
  const title = normalizeWhitespace(
    doc.title || doc.querySelector('h1')?.textContent || url
  );
  const description =
    normalizeWhitespace(
      doc
        .querySelector('meta[name="description"], meta[property="og:description"]')
        ?.getAttribute('content') || ''
    ) || undefined;
  const language = doc.documentElement?.getAttribute('lang') || undefined;

  const selection = normalizeWhitespace(
    doc.defaultView?.getSelection?.()?.toString?.() || ''
  );

  const root = findContentRoot(doc);
  const chunks: PageChunk[] = [];
  let chunkSeq = 0;
  let domIdSeq = 0;
  const nextChunkDomId = () => `cw-c-${++domIdSeq}`;

  let currentHeading: string | undefined;
  let currentLevel: number | undefined;
  let currentSelector = '';
  let currentTexts: string[] = [];
  let currentLen = 0;

  const flushChunk = () => {
    if (chunks.length >= maxChunks) return;
    const joined = normalizeWhitespace(currentTexts.join(' '));
    if (!joined) {
      currentTexts = [];
      currentLen = 0;
      return;
    }
    if (joined.length < MIN_CHUNK_CHARS && !currentHeading) {
      currentTexts = [];
      currentLen = 0;
      return;
    }

    const slices = splitLongText(joined, MAX_CHUNK_CHARS);
    for (let i = 0; i < slices.length; i++) {
      if (chunks.length >= maxChunks) break;
      chunkSeq += 1;
      chunks.push({
        id: `chunk-${chunkSeq}`,
        heading: currentHeading,
        level: currentLevel,
        text: slices[i],
        selector: currentSelector || `[data-chatweb-id="cw-c-${chunkSeq}"]`,
        index: chunks.length,
        wordCount: countWords(slices[i]),
      });
    }

    currentTexts = [];
    currentLen = 0;
  };

  const walk = (el: Element) => {
    if (chunks.length >= maxChunks) return;
    if (shouldSkipSubtree(el)) return;

    const tag = el.tagName.toUpperCase();

    if (HEADING_TAGS.has(tag)) {
      flushChunk();
      const headingText = getDirectCleanText(el);
      if (headingText) {
        currentHeading = headingText;
        currentLevel = Number(tag.slice(1));
        currentSelector = assignSelector(el, nextChunkDomId(), tagDom);
      }
      return;
    }

    if (CONTENT_BLOCK_TAGS.has(tag)) {
      // Avoid duplicating nested list/paragraph text when parent already handled
      const hasNestedBlock = Array.from(el.children).some((c) =>
        CONTENT_BLOCK_TAGS.has(c.tagName.toUpperCase())
      );
      if (!hasNestedBlock) {
        const txt = getDirectCleanText(el);
        if (txt) {
          if (currentTexts.length === 0 && !currentHeading) {
            currentSelector = assignSelector(el, nextChunkDomId(), tagDom);
          } else if (currentTexts.length === 0 && currentHeading && !currentSelector) {
            currentSelector = assignSelector(el, nextChunkDomId(), tagDom);
          }
          if (currentLen + txt.length > MAX_CHUNK_CHARS && currentTexts.length > 0) {
            flushChunk();
            currentSelector = assignSelector(el, nextChunkDomId(), tagDom);
          }
          currentTexts.push(txt);
          currentLen += txt.length + 1;
        }
        return;
      }
    }

    // Recurse into children
    if (el.children.length > 0) {
      for (const child of Array.from(el.children)) {
        walk(child);
      }
    } else if (!['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'LABEL'].includes(tag)) {
      // Leaf element with direct text (e.g. a bare <div> or <span> with article text)
      const txt = getDirectCleanText(el);
      if (txt.length >= MIN_CHUNK_CHARS) {
        if (currentTexts.length === 0) {
          currentSelector = assignSelector(el, nextChunkDomId(), tagDom);
        }
        currentTexts.push(txt);
        currentLen += txt.length + 1;
      }
    }
  };

  walk(root);
  flushChunk();

  // Fallback: if nothing extracted from root (e.g., unusual markup), grab body text
  if (chunks.length === 0 && doc.body) {
    const bodyText = getDirectCleanText(doc.body);
    if (bodyText) {
      const slices = splitLongText(bodyText, MAX_CHUNK_CHARS).slice(0, maxChunks);
      for (const slice of slices) {
        chunkSeq += 1;
        const selector = assignSelector(doc.body, `cw-c-${chunkSeq}`, tagDom);
        chunks.push({
          id: `chunk-${chunkSeq}`,
          heading: title,
          text: slice,
          selector,
          index: chunks.length,
          wordCount: countWords(slice),
        });
      }
    }
  }

  // Extract interactive elements and headings
  const elements: PageElement[] = [];
  const seenLabels = new Set<string>();
  const interactiveSelector =
    'a[href], button, input:not([type="hidden"]), textarea, select, [role="button"], [role="link"], h1, h2, h3';

  let elemSeq = 0;
  for (const el of Array.from(doc.querySelectorAll(interactiveSelector))) {
    if (elements.length >= maxElements) break;
    if (el.closest('#chatweb-hud-host, #chatweb-toast-host')) continue;
    if (isHiddenElement(el)) continue;

    // Skip elements inside skipped parent containers
    let ancestor: Element | null = el.parentElement;
    let skipped = false;
    while (ancestor && ancestor !== doc.documentElement) {
      if (isHiddenElement(ancestor) || SKIP_TAGS.has(ancestor.tagName.toUpperCase())) {
        skipped = true;
        break;
      }
      ancestor = ancestor.parentElement;
    }
    if (skipped) continue;

    const tag = el.tagName.toLowerCase();
    const label = getAccessibleLabel(el, doc);
    if (!label) continue;

    const dedupeKey = `${tag}:${label.toLowerCase()}:${el.getAttribute('href') || ''}`;
    if (seenLabels.has(dedupeKey)) continue;
    seenLabels.add(dedupeKey);

    elemSeq += 1;
    const id = `cw-e-${elemSeq}`;
    const selector = el.getAttribute('data-chatweb-id')
      ? `[data-chatweb-id="${escapeAttrValue(el.getAttribute('data-chatweb-id')!)}"]`
      : assignSelector(el, id, tagDom);

    const role = el.getAttribute('role');
    const elemType = mapElementType(tag, role);
    const item: PageElement = {
      id,
      type: elemType,
      label,
      selector,
      tagName: tag,
    };

    if (/^h[1-6]$/.test(tag)) {
      item.level = Number(tag.slice(1));
    }

    if (tag === 'a') {
      const href = el.getAttribute('href');
      if (href && !href.startsWith('javascript:')) {
        item.href = href;
      }
    }

    if (tag === 'input' || tag === 'button') {
      const inputType = el.getAttribute('type');
      if (inputType) item.inputType = inputType;
    }

    elements.push(item);
  }

  const fullText = chunks.map((chunk) => chunk.text).join('\n\n');
  const wordCount = chunks.reduce((sum, chunk) => sum + chunk.wordCount, 0);
  const metadata: Record<string, string> = {
    wordCount: String(wordCount),
  };
  if (selection) {
    metadata.selection = selection;
  }

  return {
    url,
    title,
    description,
    language,
    text: fullText,
    fetchedAt: new Date().toISOString(),
    chunks,
    elements,
    metadata,
  };
}
