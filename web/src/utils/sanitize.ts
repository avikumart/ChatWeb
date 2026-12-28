import DOMPurify from "dompurify";
import type { PageChunk, PageContext, PageElement } from "../types";

const ALLOWED_TAGS = [
  "article",
  "section",
  "header",
  "footer",
  "main",
  "aside",
  "div",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "blockquote",
  "pre",
  "code",
  "em",
  "strong",
  "b",
  "i",
  "u",
  "s",
  "mark",
  "small",
  "sub",
  "sup",
  "br",
  "hr",
  "a",
  "img",
  "figure",
  "figcaption",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "button",
  "label",
  "badge",
  "details",
  "summary",
];

const ALLOWED_ATTR = [
  "id",
  "class",
  "href",
  "src",
  "alt",
  "title",
  "colspan",
  "rowspan",
  "scope",
  "role",
  "aria-label",
  "data-chatweb-id",
  "data-chunk-id",
  "data-section",
  "type",
  "open",
  "target",
  "rel",
];

const FORBID_TAGS = [
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "svg",
  "math",
  "form",
  "input",
  "textarea",
  "select",
  "option",
  "meta",
  "link",
  "base",
  "noscript",
];

const FORBID_ATTR = [
  "style",
  "srcdoc",
  "formaction",
  "xlink:href",
  "xmlns",
  "autofocus",
  "onerror",
  "onload",
  "onclick",
  "onmouseover",
  "onfocus",
  "onblur",
  "onanimationstart",
  "ontoggle",
];

let hooksConfigured = false;

function configurePurifyHooks(): void {
  if (hooksConfigured || typeof window === "undefined") return;
  hooksConfigured = true;

  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
      const href = node.getAttribute("href") ?? "";
      if (href && !isSafeUrl(href, true)) {
        node.removeAttribute("href");
      } else if (href && /^https?:\/\//i.test(href)) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer nofollow");
      }
    }
    if (node.tagName === "IMG") {
      const src = node.getAttribute("src") ?? "";
      if (src && !isSafeUrl(src, false)) {
        node.removeAttribute("src");
      }
      node.setAttribute("loading", "lazy");
    }
  });
}

export function isSafeUrl(raw: string, allowRelative = true): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#")) return allowRelative;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return allowRelative;
  // Strip control chars and whitespace to prevent javascript: smuggling
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  if (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:") ||
    normalized.startsWith("data:") ||
    normalized.startsWith("blob:")
  ) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return allowRelative && !normalized.includes(":");
  }
}

/**
 * Strictly sanitizes untrusted webpage HTML before rendering in the preview pane.
 * Blocks scripts, event handlers, iframes, SVGs, forms, inline styles, and unsafe URL schemes.
 */
export function sanitizeHtml(dirtyHtml: string): string {
  if (!dirtyHtml) return "";
  configurePurifyHooks();
  const clean = DOMPurify.sanitize(dirtyHtml, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS,
    FORBID_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
  });
  return String(clean);
}

/**
 * Escapes plain text safely for HTML insertion.
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function slugify(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || fallback;
}

/**
 * Builds a structured PageContext from user-pasted plain text or HTML.
 * All HTML is sanitized strictly before generating chunk previews.
 */
export function buildPageFromPaste(
  rawInput: string,
  customTitle?: string,
  customUrl?: string,
): PageContext {
  const trimmed = rawInput.trim();
  const looksLikeHtml = /<\/?[a-z][\s\S]*>/i.test(trimmed);
  const url = customUrl?.trim() || "https://pasted.chatweb.local/document";
  const chunks: PageChunk[] = [];
  const elements: PageElement[] = [];

  if (looksLikeHtml && typeof DOMParser !== "undefined") {
    const safeHtml = sanitizeHtml(trimmed);
    const parser = new DOMParser();
    const doc = parser.parseFromString(safeHtml, "text/html");
    const headingNodes = doc.body.querySelectorAll("h1, h2, h3, h4");
    const title =
      customTitle?.trim() ||
      headingNodes[0]?.textContent?.trim() ||
      "Pasted Webpage Content";

    let currentHeading = title;
    let index = 0;

    const blocks = doc.body.querySelectorAll(
      "h1, h2, h3, h4, p, li, blockquote, pre, tr",
    );
    blocks.forEach((node) => {
      const text = node.textContent?.replace(/\s+/g, " ").trim() ?? "";
      if (!text) return;
      const tag = node.tagName.toLowerCase();
      if (/^h[1-4]$/.test(tag)) {
        currentHeading = text;
        const id = node.id || slugify(text, `section-${index + 1}`);
        node.setAttribute("id", id);
        node.setAttribute("data-chatweb-id", id);
        elements.push({
          id,
          type: "heading",
          tagName: tag,
          tag,
          label: text,
          text,
          selector: `#${id}`,
          level: Number(tag[1]) || 2,
        });
      } else if (text.length >= 12) {
        const chunkIndex = index;
        index += 1;
        const id = node.id || `chunk-${index}`;
        node.setAttribute("data-chatweb-id", id);
        node.setAttribute("data-chunk-id", id);
        chunks.push({
          id,
          heading: currentHeading,
          text,
          selector: `[data-chatweb-id="${id}"]`,
          tag,
          order: index,
          index: chunkIndex,
          wordCount: text.split(/\s+/).length,
        });
      }
    });

    const fullText = doc.body.textContent?.replace(/\s+/g, " ").trim() ?? "";
    if (chunks.length === 0 && fullText) {
      chunks.push({
        id: "chunk-1",
        heading: title,
        text: fullText,
        selector: '[data-chatweb-id="chunk-1"]',
        order: 1,
      });
    }

    return {
      url,
      title,
      description: fullText.slice(0, 180),
      html: doc.body.innerHTML,
      text: fullText,
      chunks,
      elements,
      wordCount: fullText ? fullText.split(/\s+/).length : 0,
      extractedAt: new Date().toISOString(),
      fetchedAt: new Date().toISOString(),
    };
  }

  // Plain text / markdown-like paste
  const paragraphs = trimmed
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  let currentHeading = customTitle?.trim() || "Pasted Content";
  const htmlParts: string[] = [];

  paragraphs.forEach((para, idx) => {
    const headingMatch = para.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      currentHeading = headingMatch[1].trim();
      const id = slugify(currentHeading, `section-${idx + 1}`);
      htmlParts.push(
        `<h2 id="${escapeHtml(id)}" data-chatweb-id="${escapeHtml(id)}">${escapeHtml(currentHeading)}</h2>`,
      );
      elements.push({
        id,
        type: "heading",
        tagName: "h2",
        tag: "h2",
        label: currentHeading,
        text: currentHeading,
        selector: `#${id}`,
        level: 2,
      });
    } else {
      const chunkIndex = chunks.length;
      const id = `chunk-${chunkIndex + 1}`;
      htmlParts.push(
        `<p data-chatweb-id="${escapeHtml(id)}" data-chunk-id="${escapeHtml(id)}">${escapeHtml(para).replace(/\n/g, "<br />")}</p>`,
      );
      chunks.push({
        id,
        heading: currentHeading,
        text: para,
        selector: `[data-chatweb-id="${id}"]`,
        tag: "p",
        order: chunkIndex + 1,
        index: chunkIndex,
        wordCount: para.split(/\s+/).length,
      });
    }
  });

  const title =
    customTitle?.trim() ||
    (elements[0]?.text ??
      (paragraphs[0]?.slice(0, 64) || "Pasted Content"));

  const fullText = chunks.map((c) => c.text).join("\n\n");

  return {
    url,
    title,
    description: fullText.slice(0, 180),
    html: htmlParts.join("\n"),
    text: fullText,
    chunks,
    elements,
    wordCount: fullText ? fullText.split(/\s+/).length : 0,
    extractedAt: new Date().toISOString(),
    fetchedAt: new Date().toISOString(),
  };
}
