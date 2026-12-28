import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ClipboardPaste,
  Eraser,
  ExternalLink,
  FileCode2,
  FileText,
  Globe,
  Layers,
  Loader2,
  ShoppingBag,
  Sparkles,
} from "lucide-react";
import type { PageContext, SamplePage, ViewerMode } from "../types";
import { isSafeUrl, sanitizeHtml } from "../utils/sanitize";

export interface HighlightTarget {
  nonce: number;
  selector?: string;
  chunkId?: string;
  text?: string;
  label?: string;
  scrollDirection?: "up" | "down" | "top" | "bottom";
}

export interface PageViewerProps {
  mode: ViewerMode;
  onModeChange: (mode: ViewerMode) => void;
  samples: SamplePage[];
  samplesLoading: boolean;
  selectedSampleId: string | null;
  onSelectSample: (sample: SamplePage) => void;
  page: PageContext | null;
  pageLoading: boolean;
  error: string | null;
  onDismissError: () => void;
  onExtractUrl: (url: string) => void;
  onLoadPaste: (raw: string, title?: string) => void;
  highlight: HighlightTarget | null;
  hasHighlights: boolean;
  onClearHighlights: () => void;
  onSectionClick?: (heading: string, text: string) => void;
}

function getSampleIcon(sample: SamplePage) {
  const hay = `${sample.id} ${sample.title} ${sample.category ?? ""}`.toLowerCase();
  if (hay.includes("api") || hay.includes("doc")) return FileCode2;
  if (hay.includes("product") || hay.includes("shop") || hay.includes("commerce")) {
    return ShoppingBag;
  }
  return FileText;
}

function escapeSelectorAttr(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function PageViewer({
  mode,
  onModeChange,
  samples,
  samplesLoading,
  selectedSampleId,
  onSelectSample,
  page,
  pageLoading,
  error,
  onDismissError,
  onExtractUrl,
  onLoadPaste,
  highlight,
  hasHighlights,
  onClearHighlights,
  onSectionClick,
}: PageViewerProps) {
  const [urlInput, setUrlInput] = useState("https://example.com");
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteContent, setPasteContent] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [activeHighlightLabel, setActiveHighlightLabel] = useState<string | null>(
    null,
  );

  const safeHtml = useMemo(() => {
    const raw = page?.html || page?.contentHtml || "";
    if (!raw) return "";
    return sanitizeHtml(raw);
  }, [page?.html, page?.contentHtml]);

  const chunkCount = page?.chunks?.length ?? 0;
  const wordCount = useMemo(() => {
    if (page?.wordCount) return page.wordCount;
    const text = page?.text || page?.chunks?.map((c) => c.text).join(" ") || "";
    return text.trim() ? text.trim().split(/\s+/).length : 0;
  }, [page]);

  // Apply scroll & animated highlight pulse whenever highlight target changes
  useEffect(() => {
    if (!highlight || !scrollRef.current || !previewRef.current) return;
    const scroller = scrollRef.current;
    const container = previewRef.current;

    if (highlight.scrollDirection) {
      const top =
        highlight.scrollDirection === "top"
          ? 0
          : highlight.scrollDirection === "bottom"
            ? scroller.scrollHeight
            : highlight.scrollDirection === "down"
              ? scroller.scrollTop + Math.max(240, scroller.clientHeight * 0.65)
              : Math.max(
                  0,
                  scroller.scrollTop - Math.max(240, scroller.clientHeight * 0.65),
                );
      if (typeof scroller.scrollTo === "function") {
        scroller.scrollTo({ top, behavior: "smooth" });
      } else {
        scroller.scrollTop = top;
      }
      setActiveHighlightLabel(
        highlight.label || `Scrolled ${highlight.scrollDirection}`,
      );
      return;
    }

    container
      .querySelectorAll(".cw-highlighted")
      .forEach((el) => el.classList.remove("cw-highlighted"));

    let target: Element | null = null;
    if (highlight.selector) {
      try {
        target = container.querySelector(highlight.selector);
      } catch {
        target = null;
      }
    }

    if (!target && highlight.chunkId) {
      const safeId = escapeSelectorAttr(highlight.chunkId);
      target =
        container.querySelector(`[data-chatweb-id="${safeId}"]`) ||
        container.querySelector(`[data-chunk-id="${safeId}"]`) ||
        container.querySelector(`#${safeId}`);
    }

    if (!target && highlight.text) {
      const needle = highlight.text.toLowerCase().slice(0, 48).trim();
      if (needle) {
        const candidates = container.querySelectorAll(
          "[data-chatweb-id], [data-chunk-id], section, h1, h2, h3, h4, p, li, blockquote, pre",
        );
        for (const el of candidates) {
          const text = el.textContent?.toLowerCase() ?? "";
          if (text.includes(needle)) {
            target = el;
            break;
          }
        }
      }
    }

    if (target) {
      target.classList.remove("cw-highlighted");
      // Force reflow so pulse restarts on repeated clicks
      void (target as HTMLElement).offsetWidth;
      target.classList.add("cw-highlighted");
      if (typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      setActiveHighlightLabel(
        highlight.label || target.textContent?.trim().slice(0, 48) || "Highlighted",
      );
    } else if (highlight.label) {
      setActiveHighlightLabel(highlight.label);
    }
  }, [highlight]);

  // Clear highlight classes when parent clears highlights
  useEffect(() => {
    if (!hasHighlights && previewRef.current) {
      previewRef.current
        .querySelectorAll(".cw-highlighted")
        .forEach((el) => el.classList.remove("cw-highlighted"));
      setActiveHighlightLabel(null);
    }
  }, [hasHighlights]);

  const handlePreviewClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target || !onSectionClick) return;
    // Allow safe external links to navigate in a new tab
    if (target.closest("a")) return;
    const section = target.closest(
      "[data-chatweb-id], [data-chunk-id], h1, h2, h3, h4, p, li, blockquote",
    ) as HTMLElement | null;
    if (!section) return;
    const text = section.textContent?.replace(/\s+/g, " ").trim() ?? "";
    if (text.length < 10) return;

    previewRef.current
      ?.querySelectorAll(".cw-highlighted")
      .forEach((el) => el.classList.remove("cw-highlighted"));
    section.classList.add("cw-highlighted");
    onSectionClick(
      section.tagName.startsWith("H") ? text : section.getAttribute("data-section") || "Selected passage",
      text.slice(0, 320),
    );
  };

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onExtractUrl(urlInput);
  };

  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteContent.trim()) return;
    onLoadPaste(pasteContent, pasteTitle.trim() || undefined);
  };

  return (
    <section className="pane viewer-pane" aria-label="Live Web Content Viewer">
      <div className="viewer-controls">
        <div
          className="mode-tabs"
          role="tablist"
          aria-label="Content source mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "samples"}
            className={`mode-tab ${mode === "samples" ? "active" : ""}`}
            onClick={() => onModeChange("samples")}
          >
            <Layers size={14} aria-hidden="true" />
            <span>Samples</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "url"}
            className={`mode-tab ${mode === "url" ? "active" : ""}`}
            onClick={() => onModeChange("url")}
          >
            <Globe size={14} aria-hidden="true" />
            <span>Any URL</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "paste"}
            className={`mode-tab ${mode === "paste" ? "active" : ""}`}
            onClick={() => onModeChange("paste")}
          >
            <ClipboardPaste size={14} aria-hidden="true" />
            <span>Paste</span>
          </button>
        </div>

        {mode === "samples" && (
          <div className="samples-strip" role="list" aria-label="Sample pages">
            {samplesLoading ? (
              <div className="sample-loading">
                <Loader2 size={14} className="spin" aria-hidden="true" />
                <span>Loading sample websites…</span>
              </div>
            ) : samples.length === 0 ? (
              <div className="sample-loading">
                <span>No sample pages available — try URL or Paste mode.</span>
              </div>
            ) : (
              samples.map((sample) => {
                const Icon = getSampleIcon(sample);
                const active = sample.id === selectedSampleId;
                return (
                  <button
                    key={sample.id}
                    type="button"
                    role="listitem"
                    className={`sample-chip ${active ? "active" : ""}`}
                    onClick={() => onSelectSample(sample)}
                    title={sample.description || sample.title}
                  >
                    <Icon size={14} aria-hidden="true" />
                    <span className="sample-chip-text">
                      {sample.category || sample.title}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}

        {mode === "url" && (
          <form className="url-form" onSubmit={handleUrlSubmit}>
            <div className="url-input-wrap">
              <Globe size={14} className="url-input-icon" aria-hidden="true" />
              <input
                type="url"
                className="text-input url-input"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://docs.example.com/guide"
                aria-label="Website URL to extract"
                required
              />
            </div>
            <button
              type="submit"
              className="primary-btn"
              disabled={pageLoading || !urlInput.trim()}
            >
              {pageLoading ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : (
                <Sparkles size={14} aria-hidden="true" />
              )}
              <span>Extract</span>
            </button>
          </form>
        )}

        {mode === "paste" && (
          <form className="paste-form" onSubmit={handlePasteSubmit}>
            <input
              type="text"
              className="text-input"
              value={pasteTitle}
              onChange={(e) => setPasteTitle(e.target.value)}
              placeholder="Page title (optional)"
              aria-label="Pasted content title"
            />
            <textarea
              className="text-area"
              rows={3}
              value={pasteContent}
              onChange={(e) => setPasteContent(e.target.value)}
              placeholder="Paste any article text, documentation, or HTML snippet…"
              aria-label="Paste webpage text or HTML"
              required
            />
            <div className="paste-actions">
              <span className="muted-hint">
                HTML is strictly sanitized before rendering.
              </span>
              <button
                type="submit"
                className="primary-btn"
                disabled={pageLoading || !pasteContent.trim()}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>Load Content</span>
              </button>
            </div>
          </form>
        )}

        {error && (
          <div className="inline-alert inline-alert-error" role="alert">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>{error}</span>
            <button
              type="button"
              className="alert-dismiss"
              onClick={onDismissError}
              aria-label="Dismiss error"
            >
              ×
            </button>
          </div>
        )}
      </div>

      {page && (
        <div className="page-meta-bar">
          <div className="page-meta-main">
            <h2 className="page-meta-title" title={page.title}>
              {page.title}
            </h2>
            <div className="page-meta-sub">
              {page.url && isSafeUrl(page.url, false) && (
                <a
                  href={page.url}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="page-meta-url"
                >
                  <span className="truncate">{page.url}</span>
                  <ExternalLink size={11} aria-hidden="true" />
                </a>
              )}
              {page.url && !isSafeUrl(page.url, false) && (
                <span className="page-meta-url truncate">{page.url}</span>
              )}
              <span className="meta-pill">
                {chunkCount === 1 ? "1 chunk" : `${chunkCount} chunks`}
              </span>
              {wordCount > 0 && (
                <span className="meta-pill">{wordCount} words</span>
              )}
            </div>
          </div>

          {hasHighlights && (
            <button
              type="button"
              className="ghost-btn clear-highlight-btn"
              onClick={onClearHighlights}
              title={activeHighlightLabel || "Clear highlights"}
            >
              <Eraser size={13} aria-hidden="true" />
              <span>Clear Highlights</span>
            </button>
          )}
        </div>
      )}

      <div className="viewer-scroll" ref={scrollRef}>
        {pageLoading ? (
          <div className="viewer-empty">
            <Loader2 size={28} className="spin accent-icon" aria-hidden="true" />
            <p className="viewer-empty-title">Extracting page structure…</p>
            <p className="viewer-empty-sub">
              Parsing headings, citations, and interactive elements safely.
            </p>
          </div>
        ) : !page ? (
          <div className="viewer-empty">
            <Globe size={32} className="accent-icon" aria-hidden="true" />
            <p className="viewer-empty-title">Select or load a website</p>
            <p className="viewer-empty-sub">
              Pick a built-in sample, enter any public URL, or paste HTML/text to
              start talking with citations.
            </p>
          </div>
        ) : safeHtml ? (
          <article
            ref={previewRef}
            className="sanitized-preview"
            onClick={handlePreviewClick}
            data-testid="sanitized-preview"
            dangerouslySetInnerHTML={{ __html: safeHtml }}
          />
        ) : (
          <article
            ref={previewRef}
            className="sanitized-preview declarative-preview"
            data-testid="declarative-preview"
          >
            <h1>{page.title}</h1>
            {page.chunks.map((chunk) => (
              <section
                key={chunk.id}
                data-chatweb-id={chunk.id}
                data-chunk-id={chunk.id}
                className="chunk-section"
                onClick={() =>
                  onSectionClick?.(chunk.heading || "Section", chunk.text)
                }
              >
                {chunk.heading && <h3>{chunk.heading}</h3>}
                <p>{chunk.text}</p>
              </section>
            ))}
          </article>
        )}
      </div>
    </section>
  );
}
