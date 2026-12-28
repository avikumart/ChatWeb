import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import type { PageChunk, PageContext, PageElement } from "./types.js";
import { sanitizeUrlForDisplay } from "./security.js";

const NOISE_SELECTORS = [
  "script",
  "style",
  "noscript",
  "svg",
  "iframe",
  "object",
  "embed",
  "template",
  "canvas",
  "audio",
  "video",
  "map",
  "area",
  "[hidden]",
  "[aria-hidden='true']",
  ".cookie-banner",
  ".cookie-consent",
  ".ad",
  ".ads",
  ".advertisement",
  ".sr-only",
  ".visually-hidden",
];

const BLOCK_TAGS = new Set([
  "p",
  "li",
  "blockquote",
  "pre",
  "td",
  "th",
  "dd",
  "dt",
  "figcaption",
]);

const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

const MAX_CHUNK_WORDS = 220;
const MAX_CHUNKS = 80;
const MAX_ELEMENTS = 160;

function normalizeWhitespace(text: string): string {
  return text.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function isHiddenByInlineStyle(style: string | undefined): boolean {
  if (!style) return false;
  const lowered = style.toLowerCase();
  return /display\s*:\s*none/.test(lowered) || /visibility\s*:\s*hidden/.test(lowered);
}

function splitLongText(text: string, maxWords: number): string[] {
  if (countWords(text) <= maxWords) return [text];

  const protectedDot = "\u0000DOT\u0000";
  const masked = text.replace(/(\d)\.(\d)/g, `$1${protectedDot}$2`);
  const sentences = (masked.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) ?? [masked]).map((s) =>
    s.replaceAll(protectedDot, ".")
  );
  const parts: string[] = [];
  let current = "";

  for (const sentence of sentences) {
    const clean = sentence.trim();
    if (!clean) continue;
    const combined = current ? `${current} ${clean}` : clean;
    if (current && countWords(combined) > maxWords) {
      parts.push(current);
      current = clean;
    } else {
      current = combined;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function sanitizeHtmlSnippet($: cheerio.CheerioAPI, root: cheerio.Cheerio<AnyNode>): string {
  const clone = root.clone();

  clone.find(NOISE_SELECTORS.join(",")).remove();
  clone.find("link, meta, base, form input[type='hidden']").remove();

  clone.find("*").each((_, el) => {
    const node = el as Element;
    const attribs = node.attribs ?? {};
    for (const attrName of Object.keys(attribs)) {
      const lowered = attrName.toLowerCase();
      if (lowered.startsWith("on") || lowered === "srcdoc") {
        $(el).removeAttr(attrName);
        continue;
      }
      if (lowered === "style" && isHiddenByInlineStyle(attribs[attrName])) {
        $(el).remove();
        return;
      }
      if (lowered === "href" || lowered === "src" || lowered === "action") {
        const val = attribs[attrName].trim();
        if (
          /^(javascript|vbscript|data):/i.test(val)
        ) {
          $(el).removeAttr(attrName);
        }
      }
    }
  });

  return clone.html()?.trim() ?? "";
}

function getSelectorForElement(
  $: cheerio.CheerioAPI,
  el: Element,
  assignedId: string
): string {
  const existingId = $(el).attr("id")?.trim();
  $(el).attr("data-chatweb-id", assignedId);
  if (existingId && /^[a-zA-Z][\w-]*$/.test(existingId)) {
    return `#${existingId}`;
  }
  return `[data-chatweb-id="${assignedId}"]`;
}

export interface ExtractHtmlOptions {
  url: string;
  title?: string;
  fetchedAt?: string;
  includeHtml?: boolean;
}

export function extractFromHtml(html: string, options: ExtractHtmlOptions): PageContext {
  const $ = cheerio.load(html);
  const fetchedAt = options.fetchedAt ?? new Date().toISOString();

  const language = $("html").attr("lang")?.trim() || undefined;
  const pageTitle =
    options.title?.trim() ||
    normalizeWhitespace($("title").first().text()) ||
    normalizeWhitespace($("meta[property='og:title']").attr("content") ?? "") ||
    normalizeWhitespace($("h1").first().text()) ||
    options.url;

  const description =
    normalizeWhitespace(
      $("meta[name='description']").attr("content") ||
        $("meta[property='og:description']").attr("content") ||
        ""
    ) || undefined;

  const metadata: Record<string, string> = {};
  const author = normalizeWhitespace($("meta[name='author']").attr("content") ?? "");
  if (author) metadata.author = author;
  const siteName = normalizeWhitespace($("meta[property='og:site_name']").attr("content") ?? "");
  if (siteName) metadata.siteName = siteName;

  // Strip noise nodes globally before extraction
  $(NOISE_SELECTORS.join(",")).remove();
  $("*").each((_, el) => {
    const style = $(el).attr("style");
    if (isHiddenByInlineStyle(style)) {
      $(el).remove();
    }
  });

  // Prefer semantic main content container if it contains meaningful text
  const mainCandidate = $("main, article, [role='main']").first();
  let root: cheerio.Cheerio<AnyNode> = $("body").length ? $("body").first() : $.root();
  if (mainCandidate.length) {
    const mainWords = countWords(normalizeWhitespace(mainCandidate.text()));
    if (mainWords >= 25) {
      root = mainCandidate;
    }
  }

  // Strip redundant <nav> inside body only when main container wasn't already isolated
  if (root.is("body")) {
    const bodyTextWithoutNav = normalizeWhitespace(
      root.clone().find("nav").remove().end().text()
    );
    if (countWords(bodyTextWithoutNav) >= 30) {
      root.find("nav").remove();
    }
  }

  const elements: PageElement[] = [];
  let elCounter = 0;

  const pushElement = (el: Omit<PageElement, "id">): string | undefined => {
    if (elements.length >= MAX_ELEMENTS) return undefined;
    const id = `cw-el-${elCounter++}`;
    elements.push({ id, ...el });
    return id;
  };

  // Build heading-aware chunks while traversing content in DOM order
  const chunks: PageChunk[] = [];
  let chunkCounter = 0;
  let currentHeading: string | undefined;
  let currentLevel: number | undefined;
  let currentSelector: string | undefined;
  let currentLines: string[] = [];
  let currentWordCount = 0;
  let currentElementIds: string[] = [];

  const flushChunk = () => {
    if (!currentLines.length) return;
    const joined = normalizeWhitespace(currentLines.join(" "));
    if (!joined) {
      currentLines = [];
      currentWordCount = 0;
      currentElementIds = [];
      return;
    }
    const parts = splitLongText(joined, MAX_CHUNK_WORDS);
    for (const part of parts) {
      if (chunks.length >= MAX_CHUNKS) break;
      const chunkId = `cw-chunk-${chunkCounter++}`;
      chunks.push({
        id: chunkId,
        heading: currentHeading,
        level: currentLevel,
        text: part,
        selector: currentSelector ?? `[data-chatweb-id="${chunkId}"]`,
        index: chunks.length,
        wordCount: countWords(part),
        elementIds: currentElementIds.length ? [...currentElementIds] : undefined,
      });
    }
    currentLines = [];
    currentWordCount = 0;
    currentElementIds = [];
  };

  const tagNodes = root
    .find("h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, td, th, dd, dt, figcaption, a[href], button, [role='button'], input, textarea, select")
    .toArray();

  const seenTextPerParent = new Set<string>();

  for (const node of tagNodes) {
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    const $el = $(el);

    // Headings start a new logical chunk
    if (HEADING_TAGS.has(tag)) {
      const headingText = normalizeWhitespace($el.text());
      if (!headingText) continue;
      flushChunk();

      const level = Number(tag.slice(1));
      const assignedId = `cw-h-${elCounter}`;
      const selector = getSelectorForElement($, el, assignedId);
      const elementId = pushElement({
        type: "heading",
        label: headingText.slice(0, 140),
        selector,
        tagName: tag,
        level,
      });

      currentHeading = headingText;
      currentLevel = level;
      currentSelector = selector;
      if (elementId) currentElementIds.push(elementId);
      continue;
    }

    // Interactive elements (links, buttons, inputs)
    if (tag === "a" && $el.attr("href")) {
      const label = normalizeWhitespace($el.text() || $el.attr("aria-label") || $el.attr("title") || "");
      const rawHref = $el.attr("href")?.trim();
      if (label && rawHref && !/^(javascript|vbscript|data):/i.test(rawHref)) {
        let resolvedHref = rawHref;
        if (!rawHref.startsWith("#")) {
          try {
            resolvedHref = new URL(rawHref, options.url).toString();
          } catch {
            resolvedHref = sanitizeUrlForDisplay(rawHref) ?? rawHref;
          }
        }
        const safeHref = sanitizeUrlForDisplay(resolvedHref);
        if (safeHref) {
          const selector = getSelectorForElement($, el, `cw-a-${elCounter}`);
          pushElement({
            type: "link",
            label: label.slice(0, 120),
            selector,
            tagName: tag,
            href: safeHref,
          });
        }
      }
      continue;
    }

    if (
      tag === "button" ||
      $el.attr("role") === "button" ||
      (tag === "input" && ["submit", "button", "reset"].includes(($el.attr("type") ?? "").toLowerCase()))
    ) {
      const label = normalizeWhitespace(
        $el.text() || $el.attr("value") || $el.attr("aria-label") || $el.attr("title") || ""
      );
      if (label) {
        const selector = getSelectorForElement($, el, `cw-btn-${elCounter}`);
        const inputType = tag === "input" ? ($el.attr("type") ?? "button").toLowerCase() : undefined;
        pushElement({
          type: "button",
          label: label.slice(0, 120),
          selector,
          tagName: tag,
          inputType,
        });
      }
      continue;
    }

    if (tag === "input" || tag === "textarea" || tag === "select") {
      const inputType = tag === "input" ? ($el.attr("type") ?? "text").toLowerCase() : tag;
      if (inputType === "hidden") continue;
      const idAttr = $el.attr("id");
      const labelText =
        (idAttr ? normalizeWhitespace($(`label[for="${idAttr}"]`).first().text()) : "") ||
        $el.attr("aria-label") ||
        $el.attr("placeholder") ||
        $el.attr("name") ||
        inputType;
      const selector = getSelectorForElement($, el, `cw-in-${elCounter}`);
      pushElement({
        type: "input",
        label: normalizeWhitespace(labelText).slice(0, 120),
        selector,
        tagName: tag,
        inputType,
      });
      continue;
    }

    // Content blocks
    if (BLOCK_TAGS.has(tag)) {
      // Skip nested duplicate blocks (e.g. <p> inside <li>)
      if ($el.find("p, li, blockquote, pre").length > 0 && tag === "li") {
        continue;
      }
      const text = normalizeWhitespace($el.text());
      if (!text || text.length < 3) continue;

      const dedupeKey = `${currentHeading ?? ""}|${text}`;
      if (seenTextPerParent.has(dedupeKey)) continue;
      seenTextPerParent.add(dedupeKey);

      const words = countWords(text);
      if (!currentSelector) {
        const assignedId = `cw-b-${chunkCounter}`;
        currentSelector = getSelectorForElement($, el, assignedId);
      } else if (!$el.attr("data-chatweb-id")) {
        $el.attr("data-chatweb-id", `cw-p-${chunkCounter}`);
      }

      if (currentWordCount > 0 && currentWordCount + words > MAX_CHUNK_WORDS) {
        flushChunk();
        currentSelector = getSelectorForElement($, el, `cw-b-${chunkCounter}`);
      }

      currentLines.push(tag === "li" ? `• ${text}` : text);
      currentWordCount += words;
    }
  }

  flushChunk();

  // Fallback if page had text inside plain <div> elements without semantic block tags
  if (!chunks.length) {
    const fallbackText = normalizeWhitespace(root.text());
    if (fallbackText) {
      return extractFromPlainText(fallbackText, {
        title: pageTitle,
        url: options.url,
        description,
        fetchedAt,
      });
    }
  }

  const fullText = chunks
    .map((c) => (c.heading ? `${c.heading}\n${c.text}` : c.text))
    .join("\n\n");

  const sanitizedHtml =
    options.includeHtml === false ? undefined : sanitizeHtmlSnippet($, root);

  return {
    url: options.url,
    title: pageTitle,
    description,
    html: sanitizedHtml,
    text: fullText,
    fetchedAt,
    language,
    chunks,
    elements,
    metadata: Object.keys(metadata).length ? metadata : undefined,
  };
}

export interface ExtractPlainTextOptions {
  url?: string;
  title?: string;
  description?: string;
  fetchedAt?: string;
}

export function extractFromPlainText(
  rawText: string,
  options: ExtractPlainTextOptions = {}
): PageContext {
  const url = options.url?.trim() || "about:pasted";
  const fetchedAt = options.fetchedAt ?? new Date().toISOString();
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");

  const chunks: PageChunk[] = [];
  const elements: PageElement[] = [];

  let currentHeading: string | undefined;
  let currentLevel: number | undefined;
  let buffer: string[] = [];
  let inferredTitle = options.title?.trim();

  const flush = () => {
    const joined = normalizeWhitespace(buffer.join(" "));
    if (!joined) {
      buffer = [];
      return;
    }
    const parts = splitLongText(joined, MAX_CHUNK_WORDS);
    for (const part of parts) {
      if (chunks.length >= MAX_CHUNKS) break;
      const id = `cw-chunk-${chunks.length}`;
      const selector = `[data-chatweb-id="${id}"]`;
      chunks.push({
        id,
        heading: currentHeading,
        level: currentLevel,
        text: part,
        selector,
        index: chunks.length,
        wordCount: countWords(part),
      });
    }
    buffer = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }

    const mdHeading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (mdHeading) {
      flush();
      const level = mdHeading[1].length;
      const heading = mdHeading[2].trim();
      if (!inferredTitle && level === 1) inferredTitle = heading;
      const elId = `cw-el-${elements.length}`;
      const chunkSelector = `[data-chatweb-id="cw-chunk-${chunks.length}"]`;
      elements.push({
        id: elId,
        type: "heading",
        label: heading.slice(0, 140),
        selector: chunkSelector,
        tagName: `h${level}`,
        level,
      });
      currentHeading = heading;
      currentLevel = level;
      continue;
    }

    buffer.push(line);
  }
  flush();

  const title =
    inferredTitle ||
    (chunks[0]?.heading ?? "") ||
    (chunks[0]?.text.slice(0, 60) ?? "Untitled Page");

  const fullText = chunks
    .map((c) => (c.heading ? `${c.heading}\n${c.text}` : c.text))
    .join("\n\n");

  return {
    url,
    title,
    description: options.description ?? chunks[0]?.text.slice(0, 180),
    text: fullText,
    fetchedAt,
    chunks,
    elements,
  };
}

export function normalizePageContext(input: Partial<PageContext>): PageContext {
  const url = input.url?.trim() || "about:blank";
  const fetchedAt = input.fetchedAt ?? new Date().toISOString();

  if (Array.isArray(input.chunks) && input.chunks.length > 0) {
    const chunks: PageChunk[] = input.chunks.slice(0, MAX_CHUNKS).map((chunk, idx) => {
      const id = chunk.id || `cw-chunk-${idx}`;
      const text = normalizeWhitespace(chunk.text ?? "");
      return {
        id,
        heading: chunk.heading ? normalizeWhitespace(chunk.heading) : undefined,
        level: chunk.level,
        text,
        selector: chunk.selector || `[data-chatweb-id="${id}"]`,
        index: typeof chunk.index === "number" ? chunk.index : idx,
        wordCount: typeof chunk.wordCount === "number" ? chunk.wordCount : countWords(text),
        elementIds: chunk.elementIds,
      };
    });

    const elements: PageElement[] = Array.isArray(input.elements)
      ? input.elements.slice(0, MAX_ELEMENTS).map((el, idx) => ({
          id: el.id || `cw-el-${idx}`,
          type: el.type ?? "text",
          label: normalizeWhitespace(el.label ?? ""),
          selector: el.selector || `[data-chatweb-id="cw-el-${idx}"]`,
          tagName: el.tagName,
          href: sanitizeUrlForDisplay(el.href),
          inputType: el.inputType,
          level: el.level,
        }))
      : chunks
          .filter((c) => c.heading)
          .map((c, idx) => ({
            id: `cw-el-${idx}`,
            type: "heading" as const,
            label: c.heading!,
            selector: c.selector,
            level: c.level ?? 2,
          }));

    const fullText =
      input.text?.trim() ||
      chunks.map((c) => (c.heading ? `${c.heading}\n${c.text}` : c.text)).join("\n\n");

    return {
      url,
      title: input.title?.trim() || chunks[0]?.heading || url,
      description: input.description?.trim(),
      html: input.html,
      text: fullText,
      fetchedAt,
      language: input.language,
      chunks,
      elements,
      metadata: input.metadata,
    };
  }

  if (input.html?.trim()) {
    return extractFromHtml(input.html, {
      url,
      title: input.title,
      fetchedAt,
    });
  }

  return extractFromPlainText(input.text ?? "", {
    url,
    title: input.title,
    description: input.description,
    fetchedAt,
  });
}
