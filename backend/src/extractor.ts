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
const MAX_JSON_LD_BYTES = 200_000;
const MAX_CODE_CHARS = 3_000;
const MAX_METADATA_VALUE_LEN = 480;

function normalizeWhitespace(text: string): string {
  return text.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeCodeBlock(text: string): string {
  const normalized = text
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/^\n+|\n+$/g, "");
  const trimmedEnd = normalized
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n");
  if (trimmedEnd.length <= MAX_CODE_CHARS) return trimmedEnd;
  return `${trimmedEnd.slice(0, MAX_CODE_CHARS).trimEnd()}\n// ... truncated`;
}

function preserveStructuredWhitespace(text: string): string {
  const trimmed = text.replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n").trim();
  if (!trimmed) return "";
  if (trimmed.includes("```")) {
    return trimmed
      .split(/(```[\s\S]*?```)/g)
      .map((part) => {
        if (part.startsWith("```") && part.endsWith("```")) {
          return part.trim();
        }
        return part
          .split("\n")
          .map((line) => normalizeWhitespace(line))
          .filter(Boolean)
          .join("\n");
      })
      .filter(Boolean)
      .join("\n");
  }
  if (trimmed.includes(" | ") && trimmed.includes("\n")) {
    return trimmed
      .split("\n")
      .map((line) => normalizeWhitespace(line))
      .filter(Boolean)
      .join("\n");
  }
  return normalizeWhitespace(trimmed);
}

function truncateMeta(value: unknown, maxLen = MAX_METADATA_VALUE_LEN): string | undefined {
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value !== "string") return undefined;
  const clean = normalizeWhitespace(value);
  if (!clean) return undefined;
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 3).trimEnd()}...` : clean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function pickSchemaType(node: Record<string, unknown>): string | undefined {
  const raw = node["@type"];
  if (typeof raw === "string") return truncateMeta(raw, 80);
  if (Array.isArray(raw)) {
    const first = raw.find((item) => typeof item === "string");
    return truncateMeta(first, 80);
  }
  return undefined;
}

function formatPersonOrOrg(value: unknown): string | undefined {
  if (typeof value === "string") return truncateMeta(value, 140);
  if (Array.isArray(value)) {
    const names = value
      .map((item) => formatPersonOrOrg(item))
      .filter((s): s is string => Boolean(s));
    return names.length ? truncateMeta(names.join(", "), 200) : undefined;
  }
  const rec = asRecord(value);
  if (rec) return truncateMeta(rec.name, 140);
  return undefined;
}

function formatAvailability(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const tail = value.replace(/^https?:\/\/schema\.org\//i, "");
  const spaced = tail.replace(/([a-z])([A-Z])/g, "$1 $2");
  return truncateMeta(spaced, 80);
}

function formatPriceWithCurrency(price: unknown, currency: unknown): string | undefined {
  const p = truncateMeta(price, 40);
  if (!p) return undefined;
  const c = truncateMeta(currency, 16);
  return c ? `${p} ${c}` : p;
}

function flattenJsonLdNodes(raw: unknown, out: Record<string, unknown>[] = [], depth = 0): Record<string, unknown>[] {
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
  if (Array.isArray(rec["@graph"])) {
    flattenJsonLdNodes(rec["@graph"], out, depth + 1);
    return out;
  }
  if (rec["@type"]) {
    out.push(rec);
  }
  return out;
}

interface StructuredDataResult {
  metadata: Record<string, string>;
  summaryLines: string[];
}

function extractStructuredMetadata($: cheerio.CheerioAPI): StructuredDataResult {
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

  $("script").each((_, el) => {
    const typeAttr = ($(el).attr("type") ?? "").trim();
    if (!/^application\/ld\+json\b/i.test(typeAttr)) return;
    const rawText = $(el).contents().text() || $(el).text() || "";
    if (!rawText.trim() || rawText.length > MAX_JSON_LD_BYTES) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }

    const nodes = flattenJsonLdNodes(parsed);
    for (const node of nodes) {
      const schemaType = pickSchemaType(node);
      if (!schemaType) continue;
      if (!schemaTypes.includes(schemaType)) {
        schemaTypes.push(schemaType);
      }

      const lower = schemaType.toLowerCase();

      if (lower.includes("product") || lower.includes("softwareapplication")) {
        const name = truncateMeta(node.name, 160);
        const brand = formatPersonOrOrg(node.brand);
        const sku = truncateMeta(node.sku, 80);
        addMeta("productName", name);
        addMeta("brand", brand);
        addMeta("sku", sku);
        addSummary("Product", name);
        addSummary("Brand", brand);
        addSummary("SKU", sku);

        const rawOffers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
        const offers = asRecord(rawOffers);
        if (offers) {
          const priceVal = offers.price ?? offers.lowPrice;
          const currencyVal = offers.priceCurrency;
          const formattedPrice = formatPriceWithCurrency(priceVal, currencyVal);
          const avail = formatAvailability(offers.availability);
          addMeta("price", truncateMeta(priceVal, 40));
          addMeta("priceCurrency", truncateMeta(currencyVal, 16));
          addMeta("availability", avail);
          addSummary("Price", formattedPrice);
          addSummary("Availability", avail);
        }

        const aggRating = asRecord(node.aggregateRating);
        if (aggRating) {
          const rating = truncateMeta(aggRating.ratingValue, 20);
          const count = truncateMeta(aggRating.reviewCount ?? aggRating.ratingCount, 20);
          addMeta("rating", rating);
          addMeta("reviewCount", count);
          if (rating) {
            addSummary("Rating", count ? `${rating} (${count} reviews)` : rating);
          }
        }
      } else if (
        lower.includes("article") ||
        lower.includes("blogposting") ||
        lower.includes("scholarly")
      ) {
        const headline = truncateMeta(node.headline ?? node.name, 200);
        const author = formatPersonOrOrg(node.author);
        const datePublished = truncateMeta(node.datePublished, 60);
        const dateModified = truncateMeta(node.dateModified, 60);
        const publisher = formatPersonOrOrg(node.publisher);
        addMeta("headline", headline);
        addMeta("author", author);
        addMeta("datePublished", datePublished);
        addMeta("dateModified", dateModified);
        addMeta("publisher", publisher);
        addSummary("Headline", headline);
        addSummary("Author", author);
        addSummary("Published", datePublished);
        addSummary("Updated", dateModified);
        addSummary("Publisher", publisher);
      } else if (lower.includes("recipe")) {
        const name = truncateMeta(node.name, 160);
        const prepTime = truncateMeta(node.prepTime, 40);
        const cookTime = truncateMeta(node.cookTime, 40);
        const totalTime = truncateMeta(node.totalTime, 40);
        const recipeYield = truncateMeta(
          Array.isArray(node.recipeYield) ? node.recipeYield[0] : node.recipeYield,
          60
        );
        addMeta("prepTime", prepTime);
        addMeta("cookTime", cookTime);
        addMeta("totalTime", totalTime);
        addMeta("recipeYield", recipeYield);
        addSummary("Recipe", name);
        addSummary("Prep time", prepTime);
        addSummary("Cook time", cookTime);
        addSummary("Total time", totalTime);
        addSummary("Yield", recipeYield);
        if (Array.isArray(node.recipeIngredient)) {
          const ingredients = node.recipeIngredient
            .map((i) => truncateMeta(i, 80))
            .filter((s): s is string => Boolean(s))
            .slice(0, 12);
          if (ingredients.length) {
            const joined = truncateMeta(ingredients.join(", "), MAX_METADATA_VALUE_LEN);
            addMeta("ingredients", joined);
            addSummary("Ingredients", joined);
          }
        }
        const aggRating = asRecord(node.aggregateRating);
        if (aggRating) {
          const rating = truncateMeta(aggRating.ratingValue, 20);
          addMeta("rating", rating);
          addSummary("Rating", rating);
        }
      } else if (lower.includes("event")) {
        const name = truncateMeta(node.name, 160);
        const startDate = truncateMeta(node.startDate, 60);
        const endDate = truncateMeta(node.endDate, 60);
        const locRec = asRecord(node.location);
        const location = locRec ? truncateMeta(locRec.name, 160) : truncateMeta(node.location, 160);
        addMeta("startDate", startDate);
        addMeta("endDate", endDate);
        addMeta("location", location);
        addSummary("Event", name);
        addSummary("Start date", startDate);
        addSummary("End date", endDate);
        addSummary("Location", location);
        const rawOffers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
        const offers = asRecord(rawOffers);
        if (offers) {
          const formattedPrice = formatPriceWithCurrency(offers.price, offers.priceCurrency);
          addMeta("price", truncateMeta(offers.price, 40));
          addMeta("priceCurrency", truncateMeta(offers.priceCurrency, 16));
          addSummary("Price", formattedPrice);
        }
      } else if (lower.includes("jobposting")) {
        const title = truncateMeta(node.title ?? node.name, 160);
        const org = formatPersonOrOrg(node.hiringOrganization);
        const employmentType = truncateMeta(
          Array.isArray(node.employmentType) ? node.employmentType.join(", ") : node.employmentType,
          80
        );
        addMeta("hiringOrganization", org);
        addMeta("employmentType", employmentType);
        addSummary("Role", title);
        addSummary("Organization", org);
        addSummary("Employment type", employmentType);
      } else if (lower.includes("faqpage") && Array.isArray(node.mainEntity)) {
        for (const item of node.mainEntity.slice(0, 8)) {
          const qRec = asRecord(item);
          const ansRec = asRecord(qRec?.acceptedAnswer);
          const q = truncateMeta(qRec?.name, 160);
          const a = truncateMeta(ansRec?.text, 240);
          if (q && a) {
            addSummary(`FAQ: ${q}`, a);
          }
        }
      }
    }
  });

  if (schemaTypes.length) {
    metadata.schemaType = truncateMeta(schemaTypes.join(", "), 160)!;
  }

  return { metadata, summaryLines: summaryLines.slice(0, 20) };
}

function detectCodeLanguage($: cheerio.CheerioAPI, preEl: Element): string | undefined {
  const codeEl = $(preEl).find("code").first();
  const candidates = [
    codeEl.length ? codeEl.attr("class") : undefined,
    $(preEl).attr("class"),
    codeEl.length ? codeEl.attr("data-language") : undefined,
    $(preEl).attr("data-language"),
    $(preEl).attr("data-lang"),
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

function serializeTable($: cheerio.CheerioAPI, tableEl: Element): { caption?: string; rows: string[] } {
  const $table = $(tableEl);
  const caption = normalizeWhitespace($table.find("caption").first().text()) || undefined;

  const trNodes = $table.find("tr").toArray().filter((tr) => $(tr).closest("table")[0] === tableEl);
  if (!trNodes.length) return { caption, rows: [] };

  const extractRowCells = (tr: Element): { text: string; isHeader: boolean }[] =>
    $(tr)
      .children("th, td")
      .toArray()
      .map((cell) => ({
        text: normalizeWhitespace($(cell).text()),
        isHeader: cell.tagName.toLowerCase() === "th",
      }));

  const parsedRows = trNodes
    .map(extractRowCells)
    .filter((cells) => cells.some((c) => c.text.length > 0));

  if (!parsedRows.length) return { caption, rows: [] };

  const theadRow = $table
    .find("thead tr")
    .toArray()
    .find((tr) => $(tr).closest("table")[0] === tableEl);

  let headers: string[] = [];
  let bodyRows = parsedRows;

  if (theadRow) {
    const candidate = extractRowCells(theadRow).map((c) => c.text);
    if (candidate.some(Boolean)) {
      headers = candidate;
      const firstHeaderKey = candidate.join("|");
      bodyRows = parsedRows.filter((row, idx) => !(idx === 0 && row.map((c) => c.text).join("|") === firstHeaderKey));
    }
  } else if (parsedRows.length > 1 && parsedRows[0].every((c) => c.isHeader)) {
    headers = parsedRows[0].map((c) => c.text);
    bodyRows = parsedRows.slice(1);
  }

  const rows: string[] = [];
  if (bodyRows.length === 0 && headers.length > 0) {
    rows.push(headers.filter(Boolean).join(" | "));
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
    if (pairs.length) {
      rows.push(pairs.join(" | "));
    }
  }

  return { caption, rows };
}

function splitTableRowsIntoParts(rows: string[], maxWords: number, caption?: string): string[] {
  const parts: string[] = [];
  let buffer: string[] = [];
  let wordTotal = 0;
  const captionWords = caption ? countWords(caption) : 0;

  for (const row of rows) {
    const rw = countWords(row);
    if (buffer.length > 0 && wordTotal + rw + captionWords > maxWords) {
      parts.push(caption ? `${caption}\n${buffer.join("\n")}` : buffer.join("\n"));
      buffer = [];
      wordTotal = 0;
    }
    buffer.push(row);
    wordTotal += rw;
  }
  if (buffer.length) {
    parts.push(caption ? `${caption}\n${buffer.join("\n")}` : buffer.join("\n"));
  }
  return parts;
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

  // Parse JSON-LD / Schema.org metadata before stripping <script> tags
  const structuredData = extractStructuredMetadata($);
  for (const [key, value] of Object.entries(structuredData.metadata)) {
    if (!metadata[key]) {
      metadata[key] = value;
    }
  }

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

  const pushStandaloneChunk = (text: string, selector: string, elementId?: string) => {
    if (chunks.length >= MAX_CHUNKS || !text.trim()) return;
    const chunkId = `cw-chunk-${chunkCounter++}`;
    chunks.push({
      id: chunkId,
      heading: currentHeading,
      level: currentLevel,
      text,
      selector,
      index: chunks.length,
      wordCount: countWords(text),
      elementIds: elementId ? [elementId] : undefined,
    });
  };

  const tagNodes = root
    .find("h1, h2, h3, h4, h5, h6, table, pre, p, li, blockquote, dd, dt, figcaption, a[href], button, [role='button'], input, textarea, select")
    .toArray();

  const seenTextPerParent = new Set<string>();

  for (const node of tagNodes) {
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    const $el = $(el);

    // Skip non-interactive elements nested inside an already-handled <table> or <pre>
    const isInteractiveTag =
      tag === "a" || tag === "button" || tag === "input" || tag === "textarea" || tag === "select" || $el.attr("role") === "button";
    if (!isInteractiveTag && tag !== "table" && $el.parents("table").length > 0) {
      continue;
    }
    if (tag !== "pre" && $el.parents("pre").length > 0) {
      continue;
    }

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

    // Row-aware table extraction
    if (tag === "table") {
      // Skip outer layout table when it contains inner tables
      if ($el.find("table").length > 0) continue;
      const { caption, rows } = serializeTable($, el);
      if (!rows.length) continue;

      flushChunk();
      const selector = getSelectorForElement($, el, `cw-tbl-${chunkCounter}`);
      const parts = splitTableRowsIntoParts(rows, MAX_CHUNK_WORDS, caption);
      for (const part of parts) {
        pushStandaloneChunk(part, selector);
      }
      continue;
    }

    // Preserve indentation, newlines, and language hint for <pre> code blocks
    if (tag === "pre") {
      const rawCode = normalizeCodeBlock($el.text());
      if (!rawCode) continue;

      flushChunk();
      const selector = getSelectorForElement($, el, `cw-pre-${chunkCounter}`);
      const lang = detectCodeLanguage($, el) ?? "";
      const fenced = `\`\`\`${lang}\n${rawCode}\n\`\`\``;
      pushStandaloneChunk(fenced, selector);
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

  // Append JSON-LD structured summary chunk when extracted
  if (structuredData.summaryLines.length && chunks.length < MAX_CHUNKS) {
    const rootSelector =
      root.attr("id") && /^[a-zA-Z][\w-]*$/.test(root.attr("id")!.trim())
        ? `#${root.attr("id")!.trim()}`
        : root.is("main")
          ? "main"
          : root.is("article")
            ? "article"
            : "body";
    const summaryText = structuredData.summaryLines.join("\n");
    const chunkId = `cw-chunk-${chunkCounter++}`;
    chunks.push({
      id: chunkId,
      heading: "Structured Details",
      level: 2,
      text: summaryText,
      selector: rootSelector,
      index: chunks.length,
      wordCount: countWords(summaryText),
    });
  }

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
      const text = preserveStructuredWhitespace(chunk.text ?? "");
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
