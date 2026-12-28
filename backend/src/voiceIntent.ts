import type {
  PageAction,
  PageChunk,
  PageContext,
  PageElement,
  VoiceCommandResult,
} from "./types.js";
import { retrieveChunks, tokenize } from "./retrieval.js";
import { sanitizeUrlForDisplay } from "./security.js";

const RISKY_ACTION_PATTERN =
  /\b(submit|buy|purchase|checkout|check\s+out|pay|payment|order|place\s+order|delete|remove|erase|cancel|unsubscribe|sign\s+out|log\s+out|logout|transfer|send\s+money|wire|confirm|deactivate|close\s+account|add\s+to\s+cart)\b/i;

function isRiskyElement(label: string, element?: PageElement): boolean {
  if (element?.inputType === "submit") return true;
  return RISKY_ACTION_PATTERN.test(label);
}

function similarityScore(query: string, candidate: string): number {
  const qLower = query.toLowerCase().trim();
  const cLower = candidate.toLowerCase().trim();
  if (!qLower || !cLower) return 0;
  if (cLower === qLower) return 1.0;
  if (cLower.includes(qLower)) return 0.9;
  if (qLower.includes(cLower) && cLower.length >= 3) return 0.8;

  const qTokens = new Set(tokenize(qLower));
  const cTokens = new Set(tokenize(cLower));
  if (!qTokens.size || !cTokens.size) return 0;

  let overlap = 0;
  for (const t of qTokens) {
    if (cTokens.has(t)) overlap += 1;
  }
  return overlap / Math.max(qTokens.size, 1);
}

function findBestSection(
  target: string,
  page?: PageContext
): { heading: string; selector: string; chunkId?: string; text?: string } | undefined {
  if (!page) return undefined;

  let bestScore = 0.25;
  let best: { heading: string; selector: string; chunkId?: string; text?: string } | undefined;

  for (const chunk of page.chunks) {
    if (chunk.heading) {
      const score = similarityScore(target, chunk.heading);
      if (score > bestScore) {
        bestScore = score;
        best = {
          heading: chunk.heading,
          selector: chunk.selector,
          chunkId: chunk.id,
          text: chunk.text,
        };
      }
    }
  }

  for (const el of page.elements) {
    if (el.type === "heading" || el.type === "section") {
      const score = similarityScore(target, el.label);
      if (score > bestScore) {
        bestScore = score;
        const chunk = page.chunks.find((c) => c.selector === el.selector);
        best = {
          heading: el.label,
          selector: el.selector,
          chunkId: chunk?.id,
          text: chunk?.text,
        };
      }
    }
  }

  if (!best) {
    const ranked = retrieveChunks(target, page, 1);
    const top = ranked[0];
    if (top && top.score >= 0.4) {
      best = {
        heading: top.chunk.heading ?? target,
        selector: top.chunk.selector,
        chunkId: top.chunk.id,
        text: top.chunk.text,
      };
    }
  }

  return best;
}

function findBestInteractiveElement(
  target: string,
  page?: PageContext
): PageElement | undefined {
  if (!page) return undefined;
  let bestScore = 0.3;
  let best: PageElement | undefined;

  for (const el of page.elements) {
    if (el.type !== "button" && el.type !== "link" && el.type !== "input") continue;
    const score = similarityScore(target, el.label);
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function findBestChunkForHighlight(
  target: string,
  page?: PageContext
): PageChunk | undefined {
  if (!page) return undefined;
  const lowered = target.toLowerCase().trim();
  const headingMatch = page.chunks.find((c) =>
    c.heading?.toLowerCase().includes(lowered)
  );
  if (headingMatch) return headingMatch;

  const ranked = retrieveChunks(target, page, 1);
  if (ranked[0] && ranked[0].score >= 0.4) {
    return ranked[0].chunk;
  }

  const textMatch = page.chunks.find((c) =>
    c.text.toLowerCase().includes(lowered)
  );
  return textMatch ?? (ranked[0] && ranked[0].score > 0 ? ranked[0].chunk : undefined);
}

function cleanTranscript(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:hey|ok|okay|hi)\s+chatweb[,:\s]*/i, "")
    .replace(/^(?:please|can you|could you|would you)\s+/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
}

export function parseVoiceCommand(
  rawTranscript: string,
  page?: PageContext
): VoiceCommandResult {
  const cleaned = cleanTranscript(rawTranscript);
  const lowered = cleaned.toLowerCase();

  if (!cleaned) {
    return {
      isCommand: false,
      intent: "empty",
      actions: [],
      spokenReply: "",
      confidence: 0,
    };
  }

  // 1. Stop speaking / barge-in
  if (
    /^(stop|stop speaking|stop talking|stop reading|quiet|be quiet|silence|hush|cancel speech|mute)$/i.test(
      lowered
    )
  ) {
    return {
      isCommand: true,
      intent: "stop_speaking",
      actions: [{ type: "stop_speaking", label: "Stopped speaking" }],
      spokenReply: "",
      confidence: 0.98,
    };
  }

  // 2. Clear highlights
  if (
    /^(clear|remove|reset|hide)\s+(all\s+)?(the\s+)?highlights?$|^unhighlight(\s+all)?$|^clear\s+selection$/i.test(
      lowered
    )
  ) {
    return {
      isCommand: true,
      intent: "clear_highlights",
      actions: [{ type: "clear_highlights", label: "Cleared highlights" }],
      spokenReply: "Highlights cleared.",
      confidence: 0.96,
    };
  }

  // 3. Open settings
  if (
    /^(open|show|go to)\s+(the\s+)?settings$|^settings$|^preferences$|^change\s+(voice|provider|api key)$/i.test(
      lowered
    )
  ) {
    return {
      isCommand: true,
      intent: "open_settings",
      actions: [{ type: "open_settings", label: "Opened settings" }],
      spokenReply: "Opening settings.",
      confidence: 0.95,
    };
  }

  // 4. Scroll top / bottom
  if (
    /^(scroll|go|jump|back|move)\s+(up\s+)?(to\s+)?(the\s+)?top(\s+of(\s+the)?\s+page)?$|^top(\s+of\s+page)?$/i.test(
      lowered
    )
  ) {
    return {
      isCommand: true,
      intent: "scroll_top",
      actions: [{ type: "scroll", direction: "top", label: "Scrolled to top" }],
      spokenReply: "Scrolling to the top of the page.",
      confidence: 0.97,
    };
  }

  if (
    /^(scroll|go|jump|move)\s+(down\s+)?(to\s+)?(the\s+)?(bottom|end)(\s+of(\s+the)?\s+page)?$|^bottom(\s+of\s+page)?$/i.test(
      lowered
    )
  ) {
    return {
      isCommand: true,
      intent: "scroll_bottom",
      actions: [{ type: "scroll", direction: "bottom", label: "Scrolled to bottom" }],
      spokenReply: "Scrolling to the bottom of the page.",
      confidence: 0.97,
    };
  }

  // 5. Scroll up / down
  if (/^(scroll|move|go|page)\s+up(\s+a\s+(bit|little))?$|^up$/i.test(lowered)) {
    return {
      isCommand: true,
      intent: "scroll_up",
      actions: [
        { type: "scroll", direction: "up", amount: 420, label: "Scrolled up" },
      ],
      spokenReply: "Scrolling up.",
      confidence: 0.95,
    };
  }

  if (/^(scroll|move|go|page)\s+down(\s+a\s+(bit|little))?$|^down$/i.test(lowered)) {
    return {
      isCommand: true,
      intent: "scroll_down",
      actions: [
        { type: "scroll", direction: "down", amount: 420, label: "Scrolled down" },
      ],
      spokenReply: "Scrolling down.",
      confidence: 0.95,
    };
  }

  // 6. Scroll / jump / navigate to a named section
  const scrollToMatch =
    /^(?:scroll|jump|go|take me|skip|navigate)\s+(?:down\s+|up\s+)?to\s+(?:the\s+)?(.+?)(?:\s+section)?$/i.exec(
      cleaned
    );
  if (scrollToMatch) {
    const rawTarget = scrollToMatch[1].trim();
    if (/^(back|forward|home)$/i.test(rawTarget)) {
      return {
        isCommand: true,
        intent: "navigate",
        actions: [
          {
            type: "navigate",
            label: `Navigate ${rawTarget.toLowerCase()}`,
            value: rawTarget.toLowerCase(),
          },
        ],
        spokenReply: `Going ${rawTarget.toLowerCase()}.`,
        confidence: 0.9,
      };
    }

    const section = findBestSection(rawTarget, page);
    if (section) {
      return {
        isCommand: true,
        intent: "scroll_to",
        actions: [
          {
            type: "scroll",
            label: `Scrolled to ${section.heading}`,
            targetSelector: section.selector,
            targetText: section.heading,
            chunkId: section.chunkId,
          },
          {
            type: "highlight",
            label: `Highlighted ${section.heading}`,
            targetSelector: section.selector,
            targetText: section.heading,
            chunkId: section.chunkId,
          },
        ],
        spokenReply: `Scrolling to ${section.heading}.`,
        confidence: 0.93,
      };
    }

    return {
      isCommand: true,
      intent: "scroll_to",
      actions: [
        {
          type: "scroll",
          label: `Scroll to ${rawTarget}`,
          targetText: rawTarget,
        },
      ],
      spokenReply: `Looking for the ${rawTarget} section.`,
      confidence: 0.72,
    };
  }

  // 7. Highlight text or section
  const highlightMatch =
    /^(?:highlight|mark|emphasize|find\s+and\s+highlight|show\s+where)\s+(?:the\s+)?(.+)$/i.exec(
      cleaned
    );
  if (highlightMatch) {
    const target = highlightMatch[1].trim().replace(/^["']|["']$/g, "");
    const chunk = findBestChunkForHighlight(target, page);
    return {
      isCommand: true,
      intent: "highlight",
      actions: [
        {
          type: "highlight",
          label: chunk?.heading
            ? `Highlighted ${chunk.heading}`
            : `Highlighted "${target.slice(0, 40)}"`,
          targetSelector: chunk?.selector,
          targetText: target,
          chunkId: chunk?.id,
        },
      ],
      spokenReply: chunk?.heading
        ? `Highlighted ${chunk.heading}.`
        : `Highlighted matches for ${target}.`,
      confidence: chunk ? 0.92 : 0.75,
    };
  }

  // 8. Read aloud (whole page or specific section)
  const readMatch =
    /^read(?:\s+me)?\s+(?:the\s+)?(.+?)(?:\s+aloud|\s+out\s+loud)?$|^read\s+(?:aloud|out\s+loud)$/i.exec(
      cleaned
    );
  if (readMatch) {
    const rawTarget = readMatch[1]?.trim() ?? "";
    const isFullPage =
      !rawTarget || /^(this\s+page|the\s+page|page|it|aloud|out\s+loud|everything|article)$/i.test(rawTarget);

    if (isFullPage) {
      const firstChunk = page?.chunks[0];
      const preview = firstChunk
        ? firstChunk.text.slice(0, 320)
        : page?.description || page?.title || "Reading this page aloud.";
      return {
        isCommand: true,
        intent: "read_aloud",
        actions: [
          {
            type: "read_aloud",
            label: "Reading page aloud",
            targetSelector: firstChunk?.selector,
            targetText: preview,
            chunkId: firstChunk?.id,
          },
        ],
        spokenReply: preview,
        confidence: 0.94,
      };
    }

    const section = findBestSection(rawTarget, page);
    if (section) {
      const snippet = (section.text ?? section.heading).slice(0, 360);
      return {
        isCommand: true,
        intent: "read_aloud",
        actions: [
          {
            type: "scroll",
            label: `Scrolled to ${section.heading}`,
            targetSelector: section.selector,
            targetText: section.heading,
            chunkId: section.chunkId,
          },
          {
            type: "highlight",
            label: `Highlighted ${section.heading}`,
            targetSelector: section.selector,
            targetText: section.heading,
            chunkId: section.chunkId,
          },
          {
            type: "read_aloud",
            label: `Reading ${section.heading}`,
            targetSelector: section.selector,
            targetText: snippet,
            chunkId: section.chunkId,
          },
        ],
        spokenReply: `${section.heading}. ${snippet}`,
        confidence: 0.92,
      };
    }
  }

  // 9. Summarize command
  if (
    /^(summari[sz]e|give\s+(?:me\s+)?a\s+summary|sum\s+(?:it|this)\s+up|tl;?dr)(?:\s+(?:this|the)\s+(?:page|article|doc|document|site))?$/i.test(
      lowered
    )
  ) {
    return {
      isCommand: true,
      intent: "summarize",
      actions: [{ type: "summarize", label: "Summarized page" }],
      spokenReply: page?.title
        ? `Summarizing ${page.title}.`
        : "Summarizing this page.",
      confidence: 0.94,
    };
  }

  // 10. Navigate (back/forward/reload/url)
  if (/^(go\s+back|back|previous\s+page)$/i.test(lowered)) {
    return {
      isCommand: true,
      intent: "navigate",
      actions: [{ type: "navigate", value: "back", label: "Go back" }],
      spokenReply: "Navigating back.",
      confidence: 0.93,
    };
  }
  if (/^(go\s+forward|forward|next\s+page)$/i.test(lowered)) {
    return {
      isCommand: true,
      intent: "navigate",
      actions: [{ type: "navigate", value: "forward", label: "Go forward" }],
      spokenReply: "Navigating forward.",
      confidence: 0.93,
    };
  }
  if (/^(reload|refresh)(\s+(this|the)\s+page)?$/i.test(lowered)) {
    return {
      isCommand: true,
      intent: "navigate",
      actions: [{ type: "navigate", value: "reload", label: "Reload page" }],
      spokenReply: "Reloading the page.",
      confidence: 0.93,
    };
  }

  const openUrlMatch = /^(?:open|visit|navigate\s+to)\s+(https?:\/\/\S+)$/i.exec(cleaned);
  if (openUrlMatch) {
    const safeUrl = sanitizeUrlForDisplay(openUrlMatch[1]);
    if (safeUrl) {
      return {
        isCommand: true,
        intent: "navigate",
        actions: [
          {
            type: "navigate",
            url: safeUrl,
            label: `Open ${safeUrl}`,
            requiresConfirm: true,
            confirmMessage: `Navigate to ${safeUrl}?`,
          },
        ],
        spokenReply: `Please confirm navigating to ${safeUrl}.`,
        confidence: 0.9,
      };
    }
  }

  // 11. Click / Press / Submit / Buy interactive element
  const clickMatch =
    /^(?:click|press|tap|push|hit|select|activate)\s+(?:on\s+)?(?:the\s+)?(.+?)(?:\s+button|\s+link|\s+tab)?$/i.exec(
      cleaned
    );
  const directActionMatch =
    /^(submit\s+(?:the\s+)?form|submit|add\s+to\s+cart|buy\s+now|checkout|check\s+out|place\s+order|delete\b.*|unsubscribe\b.*|sign\s+out|log\s+out)$/i.exec(
      cleaned
    );

  if (clickMatch || directActionMatch) {
    const target = (clickMatch ? clickMatch[1] : directActionMatch![1]).trim();
    const element = findBestInteractiveElement(target, page);
    const label = element?.label ?? target;
    const risky = isRiskyElement(label, element) || isRiskyElement(cleaned, element);

    const action: PageAction = {
      type: "click",
      label: risky ? `Confirm click: ${label}` : `Clicked ${label}`,
      targetSelector: element?.selector,
      targetText: label,
      requiresConfirm: risky ? true : undefined,
      confirmMessage: risky
        ? `Confirm before executing "${label}"? This action may submit data or change state.`
        : undefined,
    };

    return {
      isCommand: true,
      intent: risky ? "click_confirm" : "click",
      actions: [action],
      spokenReply: risky
        ? `Please confirm before I click ${label}.`
        : `Clicking ${label}.`,
      confidence: element ? 0.91 : 0.72,
    };
  }

  // 12. Focus input field
  const focusMatch = /^(?:focus|type\s+in|click\s+in)\s+(?:the\s+)?(.+?)(?:\s+input|\s+field|\s+box)?$/i.exec(cleaned);
  if (focusMatch) {
    const target = focusMatch[1].trim();
    const element = findBestInteractiveElement(target, page);
    return {
      isCommand: true,
      intent: "focus",
      actions: [
        {
          type: "focus",
          label: `Focused ${element?.label ?? target}`,
          targetSelector: element?.selector,
          targetText: element?.label ?? target,
        },
      ],
      spokenReply: `Focusing ${element?.label ?? target}.`,
      confidence: element ? 0.88 : 0.65,
    };
  }

  // Not a direct command -> treat as Q&A
  return {
    isCommand: false,
    intent: "question",
    actions: [],
    spokenReply: "",
    confidence: 0,
  };
}
