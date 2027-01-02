import type { Citation, PageChunk, PageContext } from "./types.js";

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "could",
  "did", "do", "does", "for", "from", "had", "has", "have", "how", "i",
  "if", "in", "into", "is", "it", "its", "just", "me", "more", "my", "no",
  "not", "of", "on", "or", "our", "out", "over", "page", "please", "should",
  "so", "some", "tell", "than", "that", "the", "their", "them", "then",
  "there", "these", "they", "this", "those", "to", "up", "us", "was", "we",
  "were", "what", "when", "where", "which", "who", "why", "will", "with",
  "would", "you", "your", "about", "explain", "show", "give",
]);

function lightweightStem(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
  if (word.endsWith("ed") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("es") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 3) return word.slice(0, -1);
  return word;
}

export function tokenize(text: string): string[] {
  const rawTokens = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  return rawTokens
    .filter((token) => token.length > 1 && !STOPWORDS.has(token))
    .map(lightweightStem);
}

export function isOverviewQuery(query: string): boolean {
  const lowered = query.toLowerCase().trim();
  return /\b(summari[sz]e|summary|overview|tl;?dr|key\s+takeaways?|key\s+points?|main\s+points?|highlights?|what\s+is\s+this\s+(page|article|site|doc)|about\s+this\s+page)\b/.test(
    lowered
  );
}

export interface RankedChunk {
  chunk: PageChunk;
  score: number;
  matchedTerms: string[];
}

export function retrieveChunks(
  query: string,
  page: PageContext,
  topK = 5
): RankedChunk[] {
  const chunks = page.chunks ?? [];
  if (!chunks.length) return [];

  if (isOverviewQuery(query)) {
    // Select evenly spaced representative chunks covering the entire document
    const limit = Math.min(topK, chunks.length);
    if (chunks.length <= limit) {
      return chunks.map((chunk, i) => ({
        chunk,
        score: Number((1 - i * 0.05).toFixed(3)),
        matchedTerms: [],
      }));
    }
    const selected: RankedChunk[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < limit; i += 1) {
      const idx = Math.round((i * (chunks.length - 1)) / Math.max(1, limit - 1));
      if (!seen.has(idx)) {
        seen.add(idx);
        selected.push({
          chunk: chunks[idx],
          score: Number((1 - i * 0.08).toFixed(3)),
          matchedTerms: [],
        });
      }
    }
    return selected;
  }

  const queryTerms = tokenize(query);
  if (!queryTerms.length) {
    return chunks.slice(0, topK).map((chunk, i) => ({
      chunk,
      score: Number((0.5 - i * 0.05).toFixed(3)),
      matchedTerms: [],
    }));
  }

  const uniqueQueryTerms = Array.from(new Set(queryTerms));
  const loweredQuery = query.toLowerCase().trim();

  // Compute document token arrays & frequencies
  const docTokensList = chunks.map((chunk) => {
    const bodyTokens = tokenize(chunk.text);
    const headingTokens = chunk.heading ? tokenize(chunk.heading) : [];
    const termFreq = new Map<string, number>();

    for (const t of bodyTokens) {
      termFreq.set(t, (termFreq.get(t) ?? 0) + 1);
    }
    // Heading terms carry 2.2x weight in BM25 TF
    for (const t of headingTokens) {
      termFreq.set(t, (termFreq.get(t) ?? 0) + 2.2);
    }

    return {
      chunk,
      length: bodyTokens.length + headingTokens.length * 2,
      termFreq,
    };
  });

  const N = docTokensList.length;
  const avgDl =
    docTokensList.reduce((acc, d) => acc + d.length, 0) / Math.max(1, N);

  const df = new Map<string, number>();
  for (const term of uniqueQueryTerms) {
    let count = 0;
    for (const d of docTokensList) {
      if ((d.termFreq.get(term) ?? 0) > 0) count += 1;
    }
    df.set(term, count);
  }

  const k1 = 1.5;
  const b = 0.75;

  const ranked: RankedChunk[] = docTokensList.map((doc) => {
    let score = 0;
    const matchedTerms: string[] = [];

    for (const term of uniqueQueryTerms) {
      const tf = doc.termFreq.get(term) ?? 0;
      if (tf <= 0) continue;
      matchedTerms.push(term);

      const docFreq = df.get(term) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const denom = tf + k1 * (1 - b + b * (doc.length / Math.max(1, avgDl)));
      score += idf * ((tf * (k1 + 1)) / denom);
    }

    // Bonus for exact phrase substring match in heading or body
    const cleanQuery = loweredQuery.replace(/[^\w\s]/g, "").trim();
    if (cleanQuery.length >= 4) {
      if (doc.chunk.heading?.toLowerCase().includes(cleanQuery)) {
        score += 2.5;
      } else if (doc.chunk.text.toLowerCase().includes(cleanQuery)) {
        score += 1.4;
      }
    }

    // Small boost for coverage ratio when multiple query terms match
    if (matchedTerms.length > 1) {
      score *= 1 + 0.15 * (matchedTerms.length / uniqueQueryTerms.length);
    }

    return {
      chunk: doc.chunk,
      score: Number(score.toFixed(4)),
      matchedTerms,
    };
  });

  ranked.sort((a, bItem) => {
    if (bItem.score !== a.score) return bItem.score - a.score;
    return a.chunk.index - bItem.chunk.index;
  });

  const nonZero = ranked.filter((r) => r.score > 0);
  if (!nonZero.length) {
    return chunks.slice(0, Math.min(2, topK)).map((chunk, i) => ({
      chunk,
      score: Number((0.1 - i * 0.02).toFixed(3)),
      matchedTerms: [],
    }));
  }

  return nonZero.slice(0, topK);
}

export function splitIntoSentences(text: string): string[] {
  // Temporarily protect decimals (3.5, 96.4), currency (349.00), and common titles/abbreviations
  const protectedDot = "\u0000DOT\u0000";
  const results: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^```[a-z0-9_+#.-]*$/i.test(line)) continue;

    // Keep table rows (pipe-delimited) intact even when a cell contains sentence punctuation
    if (line.includes(" | ")) {
      const cleaned = line.replace(/^•\s*/, "").trim();
      if (cleaned.length >= 6) results.push(cleaned);
      continue;
    }

    // Keep concise structured key-value lines (e.g., "Price: 49 USD", "Rating: 4.8")
    if (/^[A-Za-z][A-Za-z0-9 _-]{1,30}:\s+\S/.test(line) && line.length <= 260) {
      if (line.length >= 6) results.push(line);
      continue;
    }

    const masked = line
      .replace(/(\d)\.(\d)/g, `$1${protectedDot}$2`)
      .replace(/\b(Dr|Prof|Mr|Mrs|Ms|vs|etc|e\.g|i\.e|U\.S|No|Vol|Fig)\./gi, (m) =>
        m.replace(/\./g, protectedDot)
      );

    const parts = masked.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+/g) ?? [];
    for (const part of parts) {
      const cleaned = part.replaceAll(protectedDot, ".").replace(/^•\s*/, "").trim();
      if (cleaned.length >= 15) results.push(cleaned);
    }
  }

  return results;
}

export function selectBestQuote(
  chunk: PageChunk,
  query: string,
  maxLength = 240
): string {
  // Preserve formatting/indentation when quoting a fenced code block
  const trimmedChunk = chunk.text.trim();
  if (trimmedChunk.startsWith("```")) {
    const inner = trimmedChunk
      .replace(/^```[a-z0-9_+#.-]*\n?/i, "")
      .replace(/\n?```$/, "");
    return inner.length > maxLength ? `${inner.slice(0, maxLength - 3).trimEnd()}...` : inner;
  }

  const sentences = splitIntoSentences(chunk.text);
  if (!sentences.length) {
    return chunk.text.slice(0, maxLength).trim();
  }

  const queryTerms = new Set(tokenize(query));
  if (!queryTerms.size || isOverviewQuery(query)) {
    const first = sentences[0];
    return first.length > maxLength ? `${first.slice(0, maxLength - 3).trim()}...` : first;
  }

  let best = sentences[0];
  let bestScore = -1;

  for (const sentence of sentences) {
    const tokens = tokenize(sentence);
    let score = 0;
    const seen = new Set<string>();
    for (const t of tokens) {
      if (queryTerms.has(t) && !seen.has(t)) {
        seen.add(t);
        score += 2;
      }
    }
    if (/\d/.test(sentence) && /\b(how much|price|cost|rate|limit|many|percent|latency|battery|score|version)\b/i.test(query)) {
      score += 1.5;
    }
    if (score > bestScore) {
      bestScore = score;
      best = sentence;
    }
  }

  return best.length > maxLength ? `${best.slice(0, maxLength - 3).trim()}...` : best;
}

export function buildCitations(
  ranked: RankedChunk[],
  query: string,
  maxCitations = 4
): Citation[] {
  const results: Citation[] = [];
  const seenSelectors = new Set<string>();

  for (const item of ranked) {
    if (results.length >= maxCitations) break;
    const quote = selectBestQuote(item.chunk, query);
    if (!quote) continue;
    const key = `${item.chunk.id}:${quote.slice(0, 40)}`;
    if (seenSelectors.has(key)) continue;
    seenSelectors.add(key);

    results.push({
      id: `cit-${results.length + 1}`,
      chunkId: item.chunk.id,
      quote,
      selector: item.chunk.selector,
      heading: item.chunk.heading,
      score: Number(item.score.toFixed(3)),
    });
  }

  return results;
}

export function generatePageSuggestions(page: PageContext): string[] {
  const suggestions: string[] = ["Summarize this page", "Key takeaways"];
  const headings = page.chunks
    .map((c) => c.heading?.trim())
    .filter((h): h is string => Boolean(h && h.length >= 3 && h.length <= 45));

  const uniqueHeadings = Array.from(new Set(headings)).filter(
    (h) => h.toLowerCase() !== page.title.toLowerCase()
  );

  for (const heading of uniqueHeadings) {
    if (suggestions.length >= 4) break;
    if (/pric|plan|cost|tier|bundle/i.test(heading)) {
      suggestions.push(`What are the ${heading.toLowerCase()} details?`);
    } else if (/limit|quota|spec|requirement|benchmark|result/i.test(heading)) {
      suggestions.push(`Explain ${heading}`);
    } else if (/auth|security|privacy|return|shipping|warranty/i.test(heading)) {
      suggestions.push(`How does ${heading} work?`);
    } else {
      suggestions.push(`Tell me about ${heading}`);
    }
  }

  if (page.elements.some((e) => e.type === "button" || e.type === "link")) {
    if (suggestions.length < 5) {
      suggestions.push("What actions are on this page?");
    }
  } else if (suggestions.length < 4) {
    suggestions.push("Explain simply");
  }

  return suggestions.slice(0, 5);
}
