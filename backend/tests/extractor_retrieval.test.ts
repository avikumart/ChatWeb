import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractFromHtml,
  extractFromPlainText,
  normalizePageContext,
} from "../src/extractor.js";
import { generateLocalAnswer } from "../src/providers.js";
import {
  buildCitations,
  generatePageSuggestions,
  retrieveChunks,
  selectBestQuote,
  splitIntoSentences,
} from "../src/retrieval.js";

describe("extractor", () => {
  it("strips scripts, styles, hidden elements, and extracts heading-aware chunks and elements", () => {
    const html = `
      <!doctype html>
      <html lang="en">
        <head>
          <title>Sample Product Docs</title>
          <meta name="description" content="Docs for testing extraction" />
          <style>.hidden { display: none; }</style>
        </head>
        <body>
          <script>alert("xss")</script>
          <div style="display:none">Secret hidden text that must not appear</div>
          <main>
            <h1 id="intro">Overview</h1>
            <p onclick="evil()">Welcome to Acme Cloud. Acme delivers fast serverless compute.</p>
            <a href="javascript:alert(1)">Bad Link</a>
            <a href="/pricing">Pricing Details</a>
            <button id="buy-btn">Start Free Trial</button>
            <input type="email" placeholder="Work email" />
            <h2 id="pricing">Pricing</h2>
            <p>The Pro plan costs $49 per month and includes 10 million requests.</p>
          </main>
        </body>
      </html>
    `;

    const page = extractFromHtml(html, { url: "https://acme.example/docs" });
    assert.equal(page.title, "Sample Product Docs");
    assert.equal(page.description, "Docs for testing extraction");
    assert.equal(page.language, "en");
    assert.equal(page.text.includes("alert("), false);
    assert.equal(page.text.includes("Secret hidden text"), false);
    assert.equal(page.html?.includes("onclick="), false);
    assert.equal(page.html?.includes("javascript:"), false);
    assert.ok(page.chunks.length >= 2);
    assert.equal(page.chunks[0].heading, "Overview");
    assert.equal(page.chunks[0].selector, "#intro");
    assert.equal(page.chunks[1].heading, "Pricing");
    assert.equal(page.chunks[1].selector, "#pricing");

    const buttons = page.elements.filter((e) => e.type === "button");
    const links = page.elements.filter((e) => e.type === "link");
    const inputs = page.elements.filter((e) => e.type === "input");
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].label, "Start Free Trial");
    assert.equal(links.length, 1);
    assert.equal(links[0].href, "https://acme.example/pricing");
    assert.equal(inputs.length, 1);
  });

  it("extracts plain text with markdown headings into chunks", () => {
    const md = `
# Guide Title

Intro paragraph explaining what this guide covers in plain detail.

## Rate Limits

Projects receive 1,200 requests per minute on the Pro tier.
    `;

    const page = extractFromPlainText(md, { url: "about:pasted" });
    assert.equal(page.title, "Guide Title");
    assert.equal(page.chunks.length, 2);
    assert.equal(page.chunks[1].heading, "Rate Limits");
    assert.ok(page.chunks[1].selector.includes("data-chatweb-id"));
  });

  it("serializes tables with header-to-cell associations and preserves table selector", () => {
    const html = `
      <!doctype html>
      <html>
        <body>
          <main>
            <h2 id="plans">Pricing Plans</h2>
            <table id="pricing-table">
              <caption>Annual billing comparison</caption>
              <thead>
                <tr><th>Plan</th><th>Monthly</th><th>Requests</th><th>Notes</th></tr>
              </thead>
              <tbody>
                <tr><td>Starter</td><td>$0</td><td>100K</td><td>Community support. Great for tests.</td></tr>
                <tr><td>Pro</td><td>$49</td><td>10M</td><td>Includes SSO. Priority support</td></tr>
              </tbody>
            </table>
            <a href="/signup">Choose Pro</a>
          </main>
        </body>
      </html>
    `;

    const page = extractFromHtml(html, { url: "https://acme.example/pricing" });
    const tableChunk = page.chunks.find((c) => c.selector === "#pricing-table");
    assert.ok(tableChunk, "expected a dedicated chunk pointing to #pricing-table");
    assert.equal(tableChunk.heading, "Pricing Plans");
    assert.ok(tableChunk.text.includes("Annual billing comparison"));
    assert.ok(
      tableChunk.text.includes("Plan: Pro | Monthly: $49 | Requests: 10M | Notes: Includes SSO. Priority support")
    );
    assert.ok(
      tableChunk.text.includes("Plan: Starter | Monthly: $0 | Requests: 100K")
    );
    // Ensure cell text wasn't duplicated as a separate prose chunk
    assert.equal(page.chunks.filter((c) => c.text.includes("Includes SSO")).length, 1);

    // Ensure interactive link outside/after table is captured
    assert.ok(page.elements.some((e) => e.type === "link" && e.label === "Choose Pro"));

    // Sentence splitting should keep pipe-delimited rows intact even with cell punctuation
    const rows = splitIntoSentences(tableChunk.text);
    const proRow = rows.find((r) => r.includes("Plan: Pro"));
    assert.equal(
      proRow,
      "Plan: Pro | Monthly: $49 | Requests: 10M | Notes: Includes SSO. Priority support"
    );

    const ranked = retrieveChunks("How much does the Pro plan cost monthly?", page, 3);
    assert.equal(ranked[0].chunk.selector, "#pricing-table");
    const quote = selectBestQuote(ranked[0].chunk, "How much does the Pro plan cost monthly?");
    assert.match(quote, /Plan: Pro/);
    assert.match(quote, /\$49/);
  });

  it("extracts interactive links inside tables without duplicating cell text", () => {
    const html = `
      <main>
        <h1>API Endpoints</h1>
        <table>
          <thead><tr><th>Endpoint</th><th>Action</th></tr></thead>
          <tbody>
            <tr><td>/v1/users</td><td><a href="/docs/users">View Docs</a></td></tr>
          </tbody>
        </table>
      </main>
    `;
    const page = extractFromHtml(html, { url: "https://acme.example/api" });
    assert.ok(page.elements.some((e) => e.type === "link" && e.label === "View Docs"));
    const tblChunk = page.chunks.find((c) => c.text.includes("Endpoint: /v1/users"));
    assert.ok(tblChunk);
    assert.equal(page.chunks.filter((c) => c.text.includes("/v1/users")).length, 1);
  });

  it("preserves newlines, indentation, and language hints for <pre> code blocks", () => {
    const html = `
      <main>
        <h2>Authentication</h2>
        <p>Pass your API key in the Authorization header.</p>
        <pre id="auth-example"><code class="language-typescript">async function fetchUser(token: string) {
  const res = await fetch("https://api.acme.example/me", {
    headers: { Authorization: \`Bearer \${token}\` },
  });
  return res.json();
}</code></pre>
      </main>
    `;

    const page = extractFromHtml(html, { url: "https://acme.example/docs/auth" });
    const codeChunk = page.chunks.find((c) => c.selector === "#auth-example");
    assert.ok(codeChunk, "expected a dedicated chunk pointing to #auth-example");
    assert.equal(codeChunk.heading, "Authentication");
    assert.ok(codeChunk.text.startsWith("```typescript\n"));
    assert.ok(codeChunk.text.endsWith("\n```"));
    assert.ok(codeChunk.text.includes("\n  const res = await fetch("));
    assert.ok(codeChunk.text.includes("\n    headers: { Authorization:"));

    // normalizePageContext should keep code indentation intact when received from extension
    const normalized = normalizePageContext(page);
    const normCode = normalized.chunks.find((c) => c.selector === "#auth-example");
    assert.ok(normCode?.text.includes("\n  const res = await fetch("));
    assert.ok(normCode?.text.startsWith("```typescript\n"));

    // selectBestQuote should preserve newlines/indentation for fenced code blocks
    const quote = selectBestQuote(codeChunk, "show fetchUser token header example");
    assert.ok(quote.includes("\n  const res = await fetch("));
    assert.equal(quote.startsWith("```"), false);
  });

  it("parses JSON-LD Product, @graph Article, Event, Recipe, and ignores malformed JSON-LD", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Acme Headphones</title>
          <script type="application/ld+json">{ invalid json here </script>
          <script type="APPLICATION/LD+JSON; charset=utf-8">
            {
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "Product",
                  "name": "Acme Studio Pro",
                  "brand": { "@type": "Brand", "name": "Acme Audio" },
                  "sku": "AC-900",
                  "offers": {
                    "@type": "Offer",
                    "price": "299.00",
                    "priceCurrency": "USD",
                    "availability": "https://schema.org/InStock"
                  },
                  "aggregateRating": {
                    "@type": "AggregateRating",
                    "ratingValue": "4.8",
                    "reviewCount": "412"
                  }
                },
                {
                  "@type": "TechArticle",
                  "headline": "Studio Pro Acoustic Guide",
                  "author": { "@type": "Person", "name": "Jane Doe" },
                  "datePublished": "2026-10-01"
                }
              ]
            }
          </script>
        </head>
        <body>
          <main>
            <h1>Acme Studio Pro</h1>
            <p>Reference-grade wireless headphones designed for mixing and travel.</p>
          </main>
        </body>
      </html>
    `;

    const page = extractFromHtml(html, { url: "https://shop.acme.example/studio-pro" });
    assert.equal(page.metadata?.price, "299.00");
    assert.equal(page.metadata?.priceCurrency, "USD");
    assert.equal(page.metadata?.availability, "In Stock");
    assert.equal(page.metadata?.brand, "Acme Audio");
    assert.equal(page.metadata?.sku, "AC-900");
    assert.equal(page.metadata?.rating, "4.8");
    assert.equal(page.metadata?.reviewCount, "412");
    assert.equal(page.metadata?.author, "Jane Doe");
    assert.equal(page.metadata?.datePublished, "2026-10-01");
    assert.match(page.metadata?.schemaType ?? "", /Product/);
    assert.match(page.metadata?.schemaType ?? "", /TechArticle/);
    // Raw script content must never leak
    assert.equal(page.text.includes("invalid json here"), false);
    assert.equal(page.text.includes("@context"), false);

    // Structured summary chunk should be appended at the end and answer price/stock queries
    const lastChunk = page.chunks[page.chunks.length - 1];
    assert.equal(lastChunk.heading, "Structured Details");
    assert.ok(lastChunk.text.includes("Price: 299.00 USD"));
    assert.ok(lastChunk.text.includes("Availability: In Stock"));

    // Concise structured lines (<15 chars) must survive splitIntoSentences
    const shortLines = splitIntoSentences("Price: 49 USD\nRating: 4.8\nBrand: Acme");
    assert.deepEqual(shortLines, ["Price: 49 USD", "Rating: 4.8", "Brand: Acme"]);

    const answer = generateLocalAnswer("What is the price?", page, false);
    assert.match(answer.reply, /299\.00/);
    assert.ok(answer.citations.length >= 1);
  });

  it("extracts JSON-LD Recipe, Event, and FAQPage structured summaries", () => {
    const html = `
      <html>
        <head>
          <script type="application/ld+json">
            [
              {
                "@type": "Recipe",
                "name": "Simple Pasta",
                "prepTime": "PT10M",
                "cookTime": "PT15M",
                "recipeYield": "4 servings",
                "recipeIngredient": ["400g pasta", "2 tbsp olive oil"]
              },
              {
                "@type": "Event",
                "name": "ChatWeb Conf",
                "startDate": "2027-03-10",
                "location": { "@type": "Place", "name": "Austin Convention Center" },
                "offers": { "price": "199", "priceCurrency": "USD" }
              },
              {
                "@type": "FAQPage",
                "mainEntity": [
                  {
                    "@type": "Question",
                    "name": "Is an API key required?",
                    "acceptedAnswer": { "@type": "Answer", "text": "No, local mode works out of the box." }
                  }
                ]
              }
            ]
          </script>
        </head>
        <body><main><h1>Details</h1><p>Overview of recipe and event information.</p></main></body>
      </html>
    `;

    const page = extractFromHtml(html, { url: "https://example.com/mixed" });
    assert.equal(page.metadata?.prepTime, "PT10M");
    assert.equal(page.metadata?.startDate, "2027-03-10");
    assert.equal(page.metadata?.location, "Austin Convention Center");
    assert.equal(page.metadata?.price, "199");
    const structured = page.chunks.find((c) => c.heading === "Structured Details");
    assert.ok(structured?.text.includes("Ingredients: 400g pasta, 2 tbsp olive oil"));
    assert.ok(structured?.text.includes("FAQ: Is an API key required?: No, local mode works out of the box."));
  });
});

describe("BM25 retrieval & citations", () => {
  it("ranks the most relevant chunk first and builds grounded citations", () => {
    const page = extractFromPlainText(
      `
# Overview
CloudPulse ingests observability metrics and distributed traces globally.

# Authentication
Use Bearer API keys or OAuth 2.0 short-lived tokens for every request. Rotate keys every 90 days.

# Pricing
Free tier is $0 per month. Pro tier costs $49 per month with 90-day retention and Slack alerts.

# Webhooks
All webhook deliveries are signed with HMAC-SHA256 in the X-CloudPulse-Signature header.
      `,
      { title: "CloudPulse Docs", url: "https://docs.cloudpulse.dev" }
    );

    const ranked = retrieveChunks("How much does the Pro pricing plan cost?", page, 3);
    assert.ok(ranked.length > 0);
    assert.equal(ranked[0].chunk.heading, "Pricing");

    const citations = buildCitations(ranked, "How much does the Pro pricing plan cost?", 2);
    assert.ok(citations.length >= 1);
    assert.match(citations[0].quote, /\$49/);
    assert.equal(citations[0].heading, "Pricing");
    assert.ok(citations[0].selector);

    const suggestions = generatePageSuggestions(page);
    assert.ok(suggestions.includes("Summarize this page"));
    assert.ok(suggestions.length >= 3);
  });

  it("distributes representative chunks for overview/summary queries", () => {
    const page = extractFromPlainText(
      `
# Intro
First section content about web accessibility.

# Method
Second section about BM25 retrieval.

# Results
Third section about 96.4% accuracy.

# Future Work
Fourth section about multilingual support.
      `,
      { title: "Paper", url: "https://example.org/paper" }
    );

    const ranked = retrieveChunks("Summarize this page", page, 3);
    assert.equal(ranked.length, 3);
    const headings = ranked.map((r) => r.chunk.heading);
    assert.ok(headings.includes("Intro"));
    assert.ok(headings.includes("Future Work"));
  });
});
