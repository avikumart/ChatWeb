import type {
  AIProviderName,
  ChatMessage,
  Citation,
  PageAction,
  PageContext,
  RequestedProvider,
} from "./types.js";
import {
  buildCitations,
  isOverviewQuery,
  retrieveChunks,
  splitIntoSentences,
  tokenize,
} from "./retrieval.js";
import { sanitizeErrorMessage } from "./security.js";

export interface ProviderRequest {
  message: string;
  page?: PageContext;
  history?: ChatMessage[];
  voiceMode?: boolean;
  provider?: RequestedProvider;
  apiKey?: string;
  signal?: AbortSignal;
  onToken?: (chunk: string) => void;
}

export interface ProviderResult {
  reply: string;
  citations: Citation[];
  actions: PageAction[];
  provider: AIProviderName;
  latencyMs: number;
}

const DEFAULT_GEMINI_MODEL = "gemini-2.0-flash";
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";

export function getDefaultProvider(): AIProviderName {
  if (process.env.GEMINI_API_KEY?.trim()) return "gemini";
  if (process.env.OPENAI_API_KEY?.trim()) return "openai";
  return "local";
}

export function resolveProvider(
  requested?: RequestedProvider,
  requestApiKey?: string
): { provider: AIProviderName; apiKey?: string } {
  const cleanKey = requestApiKey?.trim() || undefined;
  const geminiKey = process.env.GEMINI_API_KEY?.trim() || undefined;
  const openaiKey = process.env.OPENAI_API_KEY?.trim() || undefined;

  if (requested === "local") {
    return { provider: "local" };
  }

  if (requested === "gemini") {
    const key = cleanKey ?? geminiKey;
    return key ? { provider: "gemini", apiKey: key } : { provider: "local" };
  }

  if (requested === "openai") {
    const key = cleanKey ?? openaiKey;
    return key ? { provider: "openai", apiKey: key } : { provider: "local" };
  }

  // auto mode: prefer env keys, or use cleanKey with Gemini/OpenAI heuristic
  if (geminiKey) return { provider: "gemini", apiKey: geminiKey };
  if (openaiKey) return { provider: "openai", apiKey: openaiKey };
  if (cleanKey) {
    if (cleanKey.startsWith("sk-")) return { provider: "openai", apiKey: cleanKey };
    return { provider: "gemini", apiKey: cleanKey };
  }
  return { provider: "local" };
}

function buildSystemPrompt(page: PageContext | undefined, voiceMode: boolean): string {
  const styleRule = voiceMode
    ? "Keep your answer concise, natural, and easy to speak aloud (2-4 sentences, no heavy markdown or code fences)."
    : "Write a clear, helpful, well-structured answer grounded strictly in the provided webpage context. Use short bullet points when listing multiple items.";

  if (!page) {
    return `You are ChatWeb, a helpful voice-first web assistant. ${styleRule}`;
  }

  return [
    "You are ChatWeb, a voice-first AI assistant that helps users understand and interact with webpages.",
    "Answer ONLY from the provided webpage excerpts. If the page does not contain the answer, say so clearly and suggest what sections are available.",
    styleRule,
    `Current Page Title: ${page.title}`,
    `Current Page URL: ${page.url}`,
  ].join("\n");
}

function formatContextForPrompt(citations: Citation[], rankedText: string[]): string {
  if (!rankedText.length) return "No webpage content provided.";
  return rankedText
    .map((block, idx) => {
      const heading = citations[idx]?.heading ? `[Section: ${citations[idx].heading}] ` : "";
      return `${idx + 1}. ${heading}${block}`;
    })
    .join("\n\n");
}

function emitTextAsTokens(
  text: string,
  onToken?: (chunk: string) => void,
  signal?: AbortSignal
): void {
  if (!onToken || !text) return;
  // Split into natural word chunks preserving whitespace
  const tokens = text.match(/\S+\s*/g) ?? [text];
  const groupSize = tokens.length > 60 ? 3 : 2;
  for (let i = 0; i < tokens.length; i += groupSize) {
    if (signal?.aborted) break;
    onToken(tokens.slice(i, i + groupSize).join(""));
  }
}

export function generateLocalAnswer(
  message: string,
  page: PageContext | undefined,
  voiceMode = false
): { reply: string; citations: Citation[]; actions: PageAction[] } {
  if (!page || !page.chunks.length) {
    return {
      reply:
        "I don't have a webpage loaded yet. Select a sample page, paste an article, or extract a URL to start asking questions.",
      citations: [],
      actions: [],
    };
  }

  const lowered = message.toLowerCase().trim();
  const isSummary = isOverviewQuery(message);
  const isActionsQuery =
    /\b(what|list|show)\b.*\b(actions?|buttons?|links?|controls?|interactive|do on this page|click)\b/.test(
      lowered
    );
  const isSimpleExplain = /\b(explain\s+simply|eli5|simple\s+terms|in\s+plain\s+english|for\s+a\s+beginner)\b/.test(
    lowered
  );
  const isTakeaways = /\b(key\s+takeaways?|key\s+points?|bullet\s+points?|main\s+points?)\b/.test(
    lowered
  );

  // Special handler: interactive actions listing
  if (isActionsQuery) {
    const buttons = page.elements.filter((e) => e.type === "button").slice(0, 6);
    const links = page.elements.filter((e) => e.type === "link").slice(0, 6);
    const headings = page.elements.filter((e) => e.type === "heading").slice(0, 6);

    const lines: string[] = [];
    if (buttons.length) {
      lines.push(`Buttons: ${buttons.map((b) => b.label).join(", ")}.`);
    }
    if (links.length) {
      lines.push(`Links: ${links.map((l) => l.label).join(", ")}.`);
    }
    if (headings.length) {
      lines.push(`Sections you can jump to: ${headings.map((h) => h.label).join(", ")}.`);
    }

    const reply = lines.length
      ? voiceMode
        ? `On ${page.title}, you can interact with: ${lines.join(" ")}`
        : `Here are the main interactive elements on **${page.title}**:\n${lines.map((l) => `- ${l}`).join("\n")}\n\nTry saying *"Scroll to ${headings[0]?.label ?? "top"}"* or *"Click ${buttons[0]?.label ?? links[0]?.label ?? "a button"}"*.`
      : `I didn't find interactive buttons or links on ${page.title}, but you can ask questions or say "read aloud".`;

    return {
      reply,
      citations: [],
      actions: [],
    };
  }

  const ranked = retrieveChunks(message, page, isSummary || isTakeaways ? 5 : 4);
  const citations = buildCitations(ranked, message, isSummary || isTakeaways ? 4 : 3);
  const actions: PageAction[] = [];

  if (citations[0]) {
    actions.push({
      type: "highlight",
      label: citations[0].heading
        ? `Highlighted ${citations[0].heading}`
        : "Highlighted source passage",
      targetSelector: citations[0].selector,
      targetText: citations[0].quote.slice(0, 120),
      chunkId: citations[0].chunkId,
    });
  }

  // Summary / Key Takeaways / Overview mode
  if (isSummary || isTakeaways) {
    const bulletItems: string[] = [];
    const seen = new Set<string>();

    for (const item of ranked) {
      const sentences = splitIntoSentences(item.chunk.text);
      const lead = sentences[0] ?? item.chunk.text.slice(0, 180);
      const cleanLead = lead.length > 200 ? `${lead.slice(0, 197).trim()}...` : lead;
      const key = cleanLead.toLowerCase().slice(0, 45);
      if (seen.has(key)) continue;
      seen.add(key);

      if (item.chunk.heading && !voiceMode) {
        bulletItems.push(`- **${item.chunk.heading}:** ${cleanLead}`);
      } else if (item.chunk.heading && voiceMode) {
        bulletItems.push(`${item.chunk.heading}: ${cleanLead}`);
      } else {
        bulletItems.push(voiceMode ? cleanLead : `- ${cleanLead}`);
      }
      if (bulletItems.length >= 4) break;
    }

    const intro = page.description
      ? `${page.title} — ${page.description}`
      : `Here is a grounded summary of ${page.title}.`;

    const reply = voiceMode
      ? `${intro} ${bulletItems.slice(0, 3).join(" ")}`
      : isTakeaways
        ? `Key takeaways from **${page.title}**:\n\n${bulletItems.join("\n")}`
        : `**${page.title}**\n\n${page.description ? `${page.description}\n\n` : ""}${bulletItems.join("\n")}`;

    return { reply, citations, actions };
  }

  // Extractive Q&A: score individual sentences across top retrieved chunks
  const queryTerms = new Set(tokenize(message));
  const numericQuery = /\b(how much|price|cost|rate|limit|quota|many|percent|latency|battery|weight|score|hours|version|size|ms|gb|mb)\b/i.test(
    lowered
  );

  interface ScoredSentence {
    sentence: string;
    heading?: string;
    score: number;
    chunkIndex: number;
  }

  const candidates: ScoredSentence[] = [];
  const seenSentences = new Set<string>();

  for (const item of ranked) {
    const sentences = splitIntoSentences(item.chunk.text);
    const headingTokens = new Set(tokenize(item.chunk.heading ?? ""));

    for (const sentence of sentences) {
      const normalized = sentence.toLowerCase().replace(/\s+/g, " ").trim();
      if (seenSentences.has(normalized)) continue;
      seenSentences.add(normalized);

      const tokens = tokenize(sentence);
      const uniqueMatches = new Set(tokens.filter((t) => queryTerms.has(t)));
      let score = uniqueMatches.size * 3.0 + item.score * 0.45;

      for (const qt of queryTerms) {
        if (headingTokens.has(qt)) score += 1.2;
      }

      if (numericQuery && /\$?\d/.test(sentence)) {
        score += 2.2;
      }

      // Slightly prefer clear, self-contained sentences
      if (sentence.length >= 35 && sentence.length <= 240) {
        score += 0.5;
      }

      candidates.push({
        sentence,
        heading: item.chunk.heading,
        score,
        chunkIndex: item.chunk.index,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const topScore = candidates[0]?.score ?? 0;

  if (!candidates.length || (queryTerms.size > 0 && ranked[0].matchedTerms.length === 0 && topScore < 1.0)) {
    const sections = page.chunks
      .map((c) => c.heading)
      .filter((h): h is string => Boolean(h))
      .slice(0, 5);
    const hint = sections.length
      ? ` Available sections include: ${sections.join(", ")}.`
      : "";
    return {
      reply: `I couldn't find a direct mention of that on "${page.title}".${hint}`,
      citations: [],
      actions: [],
    };
  }

  const maxSentences = voiceMode ? 2 : 3;
  const chosen = candidates.slice(0, maxSentences);

  if (isSimpleExplain) {
    const body = chosen.map((c) => c.sentence).join(" ");
    const reply = voiceMode
      ? `In simple terms, ${body}`
      : `In simple terms, based on **${page.title}**:\n\n${body}`;
    return { reply, citations, actions };
  }

  if (voiceMode) {
    return {
      reply: chosen.map((c) => c.sentence).join(" "),
      citations,
      actions,
    };
  }

  const primary = chosen[0];
  const extras = chosen.slice(1);
  const headingLabel = primary.heading ? `From **${primary.heading}**: ` : "";
  const reply = extras.length
    ? `${headingLabel}${primary.sentence}\n\n${extras.map((e) => `- ${e.sentence}`).join("\n")}`
    : `${headingLabel}${primary.sentence}`;

  return { reply, citations, actions };
}

async function callGemini(
  req: ProviderRequest,
  apiKey: string,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const isStreaming = Boolean(req.onToken);
  const endpoint = isStreaming
    ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const contents = [
    ...(req.history ?? []).slice(-6).map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content.slice(0, 1500) }],
    })),
    {
      role: "user",
      parts: [{ text: userPrompt }],
    },
  ];

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: req.voiceMode ? 240 : 600,
      },
    }),
    signal: req.signal ?? AbortSignal.timeout(25_000),
  });

  if (!response.ok) {
    throw new Error(`Gemini API returned HTTP ${response.status}`);
  }

  if (!isStreaming || !response.body) {
    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text =
      data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    if (!text.trim()) throw new Error("Gemini returned an empty response.");
    return text.trim();
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullText = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const parsed = JSON.parse(payload) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const delta =
          parsed.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
        if (delta) {
          fullText += delta;
          req.onToken?.(delta);
        }
      } catch {
        // Ignore malformed SSE fragments
      }
    }
  }

  if (!fullText.trim()) throw new Error("Gemini stream returned empty text.");
  return fullText.trim();
}

async function callOpenAI(
  req: ProviderRequest,
  apiKey: string,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const model = process.env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
  const isStreaming = Boolean(req.onToken);

  const messages = [
    { role: "system", content: systemPrompt },
    ...(req.history ?? []).slice(-6).map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content.slice(0, 1500),
    })),
    { role: "user", content: userPrompt },
  ];

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.3,
      max_tokens: req.voiceMode ? 240 : 600,
      stream: isStreaming,
    }),
    signal: req.signal ?? AbortSignal.timeout(25_000),
  });

  if (!response.ok) {
    throw new Error(`OpenAI API returned HTTP ${response.status}`);
  }

  if (!isStreaming || !response.body) {
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content ?? "";
    if (!text.trim()) throw new Error("OpenAI returned an empty response.");
    return text.trim();
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullText = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const delta = parsed.choices?.[0]?.delta?.content ?? "";
        if (delta) {
          fullText += delta;
          req.onToken?.(delta);
        }
      } catch {
        // Ignore malformed SSE fragments
      }
    }
  }

  if (!fullText.trim()) throw new Error("OpenAI stream returned empty text.");
  return fullText.trim();
}

export async function generateChatAnswer(req: ProviderRequest): Promise<ProviderResult> {
  const startMs = Date.now();
  const { provider, apiKey } = resolveProvider(req.provider, req.apiKey);

  // Retrieve grounded chunks upfront so both remote LLMs and local engine attach citations
  const ranked = req.page ? retrieveChunks(req.message, req.page, 5) : [];
  const citations = req.page ? buildCitations(ranked, req.message, 4) : [];
  const baseActions: PageAction[] = citations[0]
    ? [
        {
          type: "highlight",
          label: citations[0].heading
            ? `Highlighted ${citations[0].heading}`
            : "Highlighted source passage",
          targetSelector: citations[0].selector,
          targetText: citations[0].quote.slice(0, 120),
          chunkId: citations[0].chunkId,
        },
      ]
    : [];

  if (provider !== "local" && apiKey) {
    const systemPrompt = buildSystemPrompt(req.page, Boolean(req.voiceMode));
    const contextText = formatContextForPrompt(
      citations,
      ranked.map((r) => r.chunk.text)
    );
    const userPrompt = req.page
      ? `Webpage Excerpts:\n${contextText}\n\nUser Question: ${req.message}`
      : req.message;

    try {
      const reply =
        provider === "gemini"
          ? await callGemini(req, apiKey, systemPrompt, userPrompt)
          : await callOpenAI(req, apiKey, systemPrompt, userPrompt);

      return {
        reply,
        citations,
        actions: baseActions,
        provider,
        latencyMs: Date.now() - startMs,
      };
    } catch (err) {
      // Never leak API keys or abort unexpectedly on transient remote errors
      if (req.signal?.aborted) {
        throw err;
      }
      console.warn(
        `[ChatWeb] ${provider} call failed (${sanitizeErrorMessage(err)}); falling back to local grounded engine.`
      );
    }
  }

  const local = generateLocalAnswer(req.message, req.page, Boolean(req.voiceMode));
  emitTextAsTokens(local.reply, req.onToken, req.signal);

  return {
    reply: local.reply,
    citations: local.citations,
    actions: local.actions,
    provider: "local",
    latencyMs: Date.now() - startMs,
  };
}
