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
const MAX_JSON_LD_BYTES = 200_000;
const MAX_CODE_CHARS = 3_000;
const MAX_METADATA_VALUE_LEN = 480;

export interface ExtractOptions {
  url?: string;
  maxChunks?: number;
  maxElements?: number;
  tagDom?: boolean;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeCodeBlock(text: string): string {
  const normalized = text
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/^\n+|\n+$/g, '');
  const trimmedEnd = normalized
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n');
  if (trimmedEnd.length <= MAX_CODE_CHARS) return trimmedEnd;
  return `${trimmedEnd.slice(0, MAX_CODE_CHARS).trimEnd()}\n// ... truncated`;
}

function truncateMeta(value: unknown, maxLen = MAX_METADATA_VALUE_LEN): string | undefined {
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value !== 'string') return undefined;
  const clean = normalizeWhitespace(value);
  if (!clean) return undefined;
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 3).trimEnd()}...` : clean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function pickSchemaType(node: Record<string, unknown>): string | undefined {
  const raw = node['@type'];
  if (typeof raw === 'string') return truncateMeta(raw, 80);
  if (Array.isArray(raw)) {
    const first = raw.find((item) => typeof item === 'string');
    return truncateMeta(first, 80);
  }
  return undefined;
}

function formatPersonOrOrg(value: unknown): string | undefined {
  if (typeof value === 'string') return truncateMeta(value, 140);
  if (Array.isArray(value)) {
    const names = value
      .map((item) => formatPersonOrOrg(item))
      .filter((s): s is string => Boolean(s));
    return names.length ? truncateMeta(names.join(', '), 200) : undefined;
  }
  const rec = asRecord(value);
  if (rec) return truncateMeta(rec.name, 140);
  return undefined;
}

function formatAvailability(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const tail = value.replace(/^https?:\/\/schema\.org\//i, '');
  return truncateMeta(tail.replace(/([a-z])([A-Z])/g, '$1 $2'), 80);
}

function formatPriceWithCurrency(price: unknown, currency: unknown): string | undefined {
  const p = truncateMeta(price, 40);
  if (!p) return undefined;
  const c = truncateMeta(currency, 16);
  return c ? `${p} ${c}` : p;
}

function flattenJsonLdNodes(
  raw: unknown,
  out: Record<string, unknown>[] = [],
  depth = 0
): Record<string, unknown>[] {
  if (depth > 4 || out.length >= 25) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      flattenJsonLdNodes(item, out, depth + 1);
      if (out.length >= 25) break;
    }
    return out;
  }
  const rec = asRecord(raw);
  if (!rec) return out;
  if (Array.isArray(rec['@graph'])) {
    flattenJsonLdNodes(rec['@graph'], out, depth + 1);
    return out;
  }
  if (rec['@type']) out.push(rec);
  return out;
}

function extractStructuredMetadata(doc: Document): {
  metadata: Record<string, string>;
  summaryLines: string[];
} {
  const metadata: Record<string, string> = {};
  const summaryLines: string[] = [];
  const seenLines = new Set<string>();
  const schemaTypes: string[] = [];

  const addMeta = (key: string, value: string | undefined) => {
    if (!value || metadata[key]) return;
    metadata[key] = value;
  };
  const addSummary = (label: string, value: string | undefined) => {
    if (!value) return;
    const line = `${label}: ${value}`;
    if (seenLines.has(line)) return;
    seenLines.add(line);
    summaryLines.push(line);
  };

  for (const script of Array.from(doc.querySelectorAll('script'))) {
    const typeAttr = (script.getAttribute('type') || '').trim();
    if (!/^application\/ld\+json\b/i.test(typeAttr)) continue;
    const rawText = script.textContent || '';
    if (!rawText.trim() || rawText.length > MAX_JSON_LD_BYTES) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      continue;
    }

    for (const node of flattenJsonLdNodes(parsed)) {
      const schemaType = pickSchemaType(node);
      if (!schemaType) continue;
      if (!schemaTypes.includes(schemaType)) schemaTypes.push(schemaType);

      const lower = schemaType.toLowerCase();
      if (lower.includes('product') || lower.includes('softwareapplication')) {
        const name = truncateMeta(node.name, 160);
        const brand = formatPersonOrOrg(node.brand);
        const sku = truncateMeta(node.sku, 80);
        addMeta('productName', name);
        addMeta('brand', brand);
        addMeta('sku', sku);
        addSummary('Product', name);
        addSummary('Brand', brand);
        addSummary('SKU', sku);

        const rawOffers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
        const offers = asRecord(rawOffers);
        if (offers) {
          const priceVal = offers.price ?? offers.lowPrice;
          const currencyVal = offers.priceCurrency;
          const avail = formatAvailability(offers.availability);
          addMeta('price', truncateMeta(priceVal, 40));
          addMeta('priceCurrency', truncateMeta(currencyVal, 16));
          addMeta('availability', avail);
          addSummary('Price', formatPriceWithCurrency(priceVal, currencyVal));
          addSummary('Availability', avail);
        }

        const aggRating = asRecord(node.aggregateRating);
        if (aggRating) {
          const rating = truncateMeta(aggRating.ratingValue, 20);
          const count = truncateMeta(aggRating.reviewCount ?? aggRating.ratingCount, 20);
          addMeta('rating', rating);
          addMeta('reviewCount', count);
          if (rating) addSummary('Rating', count ? `${rating} (${count} reviews)` : rating);
        }
      } else if (
        lower.includes('article') ||
        lower.includes('blogposting') ||
        lower.includes('scholarly')
      ) {
        const headline = truncateMeta(node.headline ?? node.name, 200);
        const author = formatPersonOrOrg(node.author);
        const datePublished = truncateMeta(node.datePublished, 60);
        const dateModified = truncateMeta(node.dateModified, 60);
        const publisher = formatPersonOrOrg(node.publisher);
        addMeta('headline', headline);
        addMeta('author', author);
        addMeta('datePublished', datePublished);
        addMeta('dateModified', dateModified);
        addMeta('publisher', publisher);
        addSummary('Headline', headline);
        addSummary('Author', author);
        addSummary('Published', datePublished);
        addSummary('Updated', dateModified);
        addSummary('Publisher', publisher);
      } else if (lower.includes('recipe')) {
        const name = truncateMeta(node.name, 160);
        const prepTime = truncateMeta(node.prepTime, 40);
        const cookTime = truncateMeta(node.cookTime, 40);
        const totalTime = truncateMeta(node.totalTime, 40);
        const recipeYield = truncateMeta(
          Array.isArray(node.recipeYield) ? node.recipeYield[0] : node.recipeYield,
          60
        );
        addMeta('prepTime', prepTime);
        addMeta('cookTime', cookTime);
        addMeta('totalTime', totalTime);
        addMeta('recipeYield', recipeYield);
        addSummary('Recipe', name);
        addSummary('Prep time', prepTime);
        addSummary('Cook time', cookTime);
        addSummary('Total time', totalTime);
        addSummary('Yield', recipeYield);
        if (Array.isArray(node.recipeIngredient)) {
          const ingredients = node.recipeIngredient
            .map((i) => truncateMeta(i, 80))
            .filter((s): s is string => Boolean(s))
            .slice(0, 12);
          if (ingredients.length) {
            const joined = truncateMeta(ingredients.join(', '), MAX_METADATA_VALUE_LEN);
            addMeta('ingredients', joined);
            addSummary('Ingredients', joined);
          }
        }
      } else if (lower.includes('event')) {
        const name = truncateMeta(node.name, 160);
        const startDate = truncateMeta(node.startDate, 60);
        const endDate = truncateMeta(node.endDate, 60);
        const locRec = asRecord(node.location);
        const location = locRec ? truncateMeta(locRec.name, 160) : truncateMeta(node.location, 160);
        addMeta('startDate', startDate);
        addMeta('endDate', endDate);
        addMeta('location', location);
        addSummary('Event', name);
        addSummary('Start date', startDate);
        addSummary('End date', endDate);
        addSummary('Location', location);
        const rawOffers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
        const offers = asRecord(rawOffers);
        if (offers) {
          addMeta('price', truncateMeta(offers.price, 40));
          addMeta('priceCurrency', truncateMeta(offers.priceCurrency, 16));
          addSummary('Price', formatPriceWithCurrency(offers.price, offers.priceCurrency));
        }
      } else if (lower.includes('jobposting')) {
        const title = truncateMeta(node.title ?? node.name, 160);
        const org = formatPersonOrOrg(node.hiringOrganization);
        const employmentType = truncateMeta(
          Array.isArray(node.employmentType) ? node.employmentType.join(', ') : node.employmentType,
          80
        );
        addMeta('hiringOrganization', org);
        addMeta('employmentType', employmentType);
        addSummary('Role', title);
        addSummary('Organization', org);
        addSummary('Employment type', employmentType);
      } else if (lower.includes('faqpage') && Array.isArray(node.mainEntity)) {
        for (const item of node.mainEntity.slice(0, 8)) {
          const qRec = asRecord(item);
          const ansRec = asRecord(qRec?.acceptedAnswer);
          const q = truncateMeta(qRec?.name, 160);
          const a = truncateMeta(ansRec?.text, 240);
          if (q && a) addSummary(`FAQ: ${q}`, a);
        }
      }
    }
  }

  if (schemaTypes.length) {
    metadata.schemaType = truncateMeta(schemaTypes.join(', '), 160)!;
  }

  return { metadata, summaryLines: summaryLines.slice(0, 20) };
}

function detectCodeLanguage(preEl: Element): string | undefined {
  const codeEl = preEl.querySelector('code');
  const candidates = [
    codeEl?.getAttribute('class'),
    preEl.getAttribute('class'),
    codeEl?.getAttribute('data-language'),
    preEl.getAttribute('data-language'),
    preEl.getAttribute('data-lang'),
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    const match = /(?:^|\s)(?:language|lang)-([a-z0-9_+#.-]+)/i.exec(raw);
    if (match) return match[1].toLowerCase();
    if (/^[a-z0-9_+#.-]{1,24}$/i.test(raw.trim())) {
      return raw.trim().toLowerCase();
    }
  }
  return undefined;
}

function serializeTableElement(tableEl: Element): { caption?: string; rows: string[] } {
  const captionEl = tableEl.querySelector('caption');
  const caption = captionEl ? normalizeWhitespace(captionEl.textContent || '') || undefined : undefined;

  const trNodes = Array.from(tableEl.querySelectorAll('tr')).filter(
    (tr) => tr.closest('table') === tableEl
  );
  if (!trNodes.length) return { caption, rows: [] };

  const extractRowCells = (tr: Element): { text: string; isHeader: boolean }[] =>
    Array.from(tr.children)
      .filter((c) => c.tagName.toUpperCase() === 'TH' || c.tagName.toUpperCase() === 'TD')
      .map((cell) => ({
        text: getDirectCleanText(cell),
        isHeader: cell.tagName.toUpperCase() === 'TH',
      }));

  const parsedRows = trNodes
    .map(extractRowCells)
    .filter((cells) => cells.some((c) => c.text.length > 0));
  if (!parsedRows.length) return { caption, rows: [] };

  const theadRow = Array.from(tableEl.querySelectorAll('thead tr')).find(
    (tr) => tr.closest('table') === tableEl
  );

  let headers: string[] = [];
  let bodyRows = parsedRows;

  if (theadRow) {
    const candidate = extractRowCells(theadRow).map((c) => c.text);
    if (candidate.some(Boolean)) {
      headers = candidate;
      const firstHeaderKey = candidate.join('|');
      bodyRows = parsedRows.filter(
        (row, idx) => !(idx === 0 && row.map((c) => c.text).join('|') === firstHeaderKey)
      );
    }
  } else if (parsedRows.length > 1 && parsedRows[0].every((c) => c.isHeader)) {
    headers = parsedRows[0].map((c) => c.text);
    bodyRows = parsedRows.slice(1);
  }

  const rows: string[] = [];
  if (bodyRows.length === 0 && headers.length > 0) {
    rows.push(headers.filter(Boolean).join(' | '));
    return { caption, rows };
  }

  for (const row of bodyRows) {
    const pairs: string[] = [];
    for (let i = 0; i < row.length; i += 1) {
      const value = row[i].text;
      if (!value) continue;
      const header = headers[i]?.trim();
      pairs.push(header && header !== value ? `${header}: ${value}` : value);
    }
    if (pairs.length) rows.push(pairs.join(' | '));
  }

  return { caption, rows };
}

function splitTableRowsIntoParts(rows: string[], maxLen: number, caption?: string): string[] {
  const parts: string[] = [];
  let buf: string[] = [];
  let len = caption ? caption.length + 1 : 0;

  for (const row of rows) {
    if (buf.length > 0 && len + row.length + 1 > maxLen) {
      parts.push(caption ? `${caption}\n${buf.join('\n')}` : buf.join('\n'));
      buf = [];
      len = caption ? caption.length + 1 : 0;
    }
    buf.push(row);
    len += row.length + 1;
  }
  if (buf.length) {
    parts.push(caption ? `${caption}\n${buf.join('\n')}` : buf.join('\n'));
  }
  return parts;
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

  // Parse JSON-LD / Schema.org metadata before walk() skips <script> nodes
  const structuredData = extractStructuredMetadata(doc);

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

  const pushStandaloneChunk = (text: string, selector: string) => {
    if (chunks.length >= maxChunks || !text.trim()) return;
    chunkSeq += 1;
    chunks.push({
      id: `chunk-${chunkSeq}`,
      heading: currentHeading,
      level: currentLevel,
      text,
      selector,
      index: chunks.length,
      wordCount: countWords(text),
    });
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

    if (tag === 'TABLE') {
      // Skip outer layout table containing inner tables
      if (el.querySelector('table')) {
        for (const child of Array.from(el.children)) walk(child);
        return;
      }
      const { caption, rows } = serializeTableElement(el);
      if (rows.length > 0) {
        flushChunk();
        const tableSelector = assignSelector(el, nextChunkDomId(), tagDom);
        for (const part of splitTableRowsIntoParts(rows, MAX_CHUNK_CHARS, caption)) {
          pushStandaloneChunk(part, tableSelector);
        }
      }
      return;
    }

    if (tag === 'PRE') {
      const rawCode = normalizeCodeBlock(el.textContent || '');
      if (rawCode) {
        flushChunk();
        const preSelector = assignSelector(el, nextChunkDomId(), tagDom);
        const lang = detectCodeLanguage(el) || '';
        pushStandaloneChunk(`\`\`\`${lang}\n${rawCode}\n\`\`\``, preSelector);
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

  // Append JSON-LD structured summary chunk when extracted
  if (structuredData.summaryLines.length > 0 && chunks.length < maxChunks) {
    chunkSeq += 1;
    const summaryText = structuredData.summaryLines.join('\n');
    const rootSelector = assignSelector(root, nextChunkDomId(), tagDom);
    chunks.push({
      id: `chunk-${chunkSeq}`,
      heading: 'Structured Details',
      level: 2,
      text: summaryText,
      selector: rootSelector,
      index: chunks.length,
      wordCount: countWords(summaryText),
    });
  }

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
    ...structuredData.metadata,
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
