import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractFromHtml, extractFromPlainText } from "../src/extractor.js";
import {
  buildCitations,
  generatePageSuggestions,
  retrieveChunks,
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
