import { extractFromHtml } from "./extractor.js";
import type { SamplePage } from "./types.js";

const API_DOCS_HTML = `<!doctype html>
<html lang="en">
<head>
  <title>CloudPulse REST API v3 Documentation</title>
  <meta name="description" content="Complete developer guide for CloudPulse telemetry ingestion, real-time alerts, OAuth authentication, rate limits, and pricing tiers." />
</head>
<body>
  <main>
    <h1 id="overview">CloudPulse REST API v3</h1>
    <p>CloudPulse provides low-latency observability APIs for ingesting metrics, distributed traces, and structured logs across cloud and edge workloads. All v3 endpoints are served over TLS 1.3 at https://api.cloudpulse.dev/v3 with JSON payloads and predictable cursor pagination.</p>
    <p>Use this guide to configure authentication, understand per-plan rate limits, inspect webhook signatures, and review pricing before moving to production.</p>
    <button id="get-api-key">Get API Key</button>
    <button id="view-changelog">View Changelog</button>

    <h2 id="authentication">Authentication</h2>
    <p>Every request to CloudPulse requires a bearer API key passed in the Authorization header or an OAuth 2.0 short-lived access token. Project-scoped keys can be restricted to read-only metrics, ingestion-only telemetry, or full administrative permissions.</p>
    <p>Keys should be rotated every 90 days using the zero-downtime key rotation endpoint. Never embed production API keys in client-side browser bundles or public repositories.</p>

    <h2 id="quickstart">Quickstart</h2>
    <p>Send your first telemetry event by posting a JSON array of metric points to /v3/metrics/ingest. Each batch supports up to 1,000 events and returns HTTP 202 Accepted with an ingestion trace ID within 15 milliseconds at p95.</p>
    <pre>POST https://api.cloudpulse.dev/v3/metrics/ingest — Content-Type: application/json — Authorization: Bearer cp_live_your_key</pre>

    <h2 id="rate-limits">Rate Limits and Quotas</h2>
    <p>Rate limits are enforced per project using a sliding 60-second window. Every response includes X-RateLimit-Limit, X-RateLimit-Remaining, and Retry-After headers when throttled with HTTP 429.</p>
    <ul>
      <li>Free tier: 60 requests per minute and 500,000 metric events per month.</li>
      <li>Pro tier: 1,200 requests per minute and 25 million metric events per month.</li>
      <li>Enterprise tier: Custom burst quotas starting at 10,000 requests per minute with dedicated ingest pools.</li>
    </ul>

    <h2 id="pricing">Pricing Tiers</h2>
    <p>CloudPulse offers transparent usage-based billing with no surprise overage penalties. Teams can start for free and upgrade instantly when throughput grows.</p>
    <ul>
      <li>Free Plan: $0 per month — 1 project, 7-day data retention, email community support.</li>
      <li>Pro Plan: $49 per month — up to 10 projects, 90-day retention, Slack alerts, and 99.9% uptime SLA.</li>
      <li>Enterprise Plan: $299 per month base — unlimited projects, 1-year retention, SAML SSO, audit logs, and 99.99% SLA.</li>
    </ul>
    <button id="contact-sales">Contact Sales</button>

    <h2 id="webhooks">Webhooks and Security</h2>
    <p>Alert webhooks are signed using HMAC-SHA256 in the X-CloudPulse-Signature header. Always verify the signature against the raw request body using a constant-time comparison and reject timestamps older than 5 minutes to prevent replay attacks.</p>
    <p>Failed webhook deliveries are retried automatically with exponential backoff for up to 24 hours across 8 attempts.</p>

    <h2 id="error-codes">Common Error Codes</h2>
    <p>HTTP 400 indicates a malformed JSON body or missing required metric timestamp. HTTP 401 means the API key is missing, expired, or revoked. HTTP 429 signals that your project exceeded its per-minute rate limit, and HTTP 503 indicates temporary upstream maintenance with automatic retry guidance.</p>
  </main>
</body>
</html>`;

const RESEARCH_PAPER_HTML = `<!doctype html>
<html lang="en">
<head>
  <title>Attention-Guided Speech Interfaces for Accessible Web Navigation</title>
  <meta name="description" content="Peer-reviewed study evaluating voice-first grounded web assistants across 42 participants, achieving 38% faster task completion and 96.4% citation accuracy." />
  <meta name="author" content="Dr. Maya Lin, Prof. David Okafor, Elena Ruiz" />
</head>
<body>
  <article>
    <h1 id="title">Attention-Guided Speech Interfaces for Accessible Web Navigation</h1>
    <p>Published in the Journal of Human-Computer Interaction, 2026. Authors: Dr. Maya Lin, Prof. David Okafor, and Elena Ruiz.</p>

    <h2 id="abstract">Abstract</h2>
    <p>Complex modern webpages challenge screen-reader users and hands-free operators who must traverse dense DOM hierarchies to locate actionable answers. We introduce VoiceDOM, an attention-guided speech interface combining heading-aware DOM chunking, lexical BM25 retrieval, and grounded citation highlighting.</p>
    <p>Across a controlled evaluation of 42 participants navigating documentation, research, and commerce websites, VoiceDOM reduced median information-seeking time by 38% while achieving 96.4% factual grounding accuracy with zero unconfirmed destructive clicks.</p>

    <h2 id="introduction">Introduction</h2>
    <p>Traditional voice assistants disconnect speech answers from the visual webpage context, forcing users to listen passively to long prose without knowing where claims originate. Prior accessibility tools either read pages linearly or summarize text without supporting interactive commands such as scrolling to pricing tables or highlighting equations.</p>
    <p>Our goal is a bidirectional web interface where spoken questions produce tightly cited answers linked directly to DOM selectors and safe, reversible page actions.</p>

    <h2 id="methodology">Methodology and Architecture</h2>
    <p>The extraction pipeline removes non-content scripts, hidden nodes, and duplicate navigation chrome before segmenting pages into heading-aware chunks averaging 140 words. Each chunk retains a stable CSS selector using explicit element IDs or synthetic data attributes.</p>
    <p>Retrieval relies on a lightweight BM25 ranker with 2.2x heading term weighting and sentence-level quote selection. Safety guards classify interactive actions so mutating controls—such as form submissions, purchases, or account deletions—always pause for explicit user confirmation.</p>

    <h2 id="benchmarks">Benchmark Evaluation</h2>
    <p>We benchmarked VoiceDOM across 180 real-world webpages covering technical API docs, academic articles, and product detail pages. End-to-end median response latency using local extractive grounding was 42 milliseconds (p95: 94 ms), compared to 890 milliseconds when routing to remote LLM endpoints.</p>
    <ul>
      <li>Retrieval Recall@3: 94.8% across factual lookup queries.</li>
      <li>Citation Exactness: 96.4% of quotes mapped directly to the supporting DOM paragraph.</li>
      <li>Safety Guard Precision: 100% of payment and submit actions required confirmation.</li>
      <li>WCAG 2.2 AA Contrast and Keyboard Compliance: Passed all automated and manual audits.</li>
    </ul>

    <h2 id="user-study">User Study Results</h2>
    <p>Forty-two participants (including 14 screen-reader users and 10 participants with motor impairments) completed 6 realistic navigation tasks per site. Mean System Usability Scale (SUS) score rose from 61.3 for baseline linear browsing to 86.7 for VoiceDOM.</p>
    <p>Participants highlighted barge-in interruption and clickable citation pills as the most valuable features, noting that instant visual pulsing helped them verify prices and specifications quickly.</p>

    <h2 id="limitations">Limitations and Future Work</h2>
    <p>Current extraction focuses on textual DOM content and does not yet interpret charts embedded purely inside canvas elements or scanned PDF images. Future iterations will incorporate lightweight client-side OCR and multilingual speech intent grammars covering Spanish, Mandarin, and Hindi.</p>
  </article>
</body>
</html>`;

const ECOMMERCE_HTML = `<!doctype html>
<html lang="en">
<head>
  <title>AuraSound Studio Pro ANC Headphones</title>
  <meta name="description" content="Flagship wireless over-ear headphones featuring adaptive noise cancellation, 45-hour battery life, spatial audio, and lossless USB-C playback." />
</head>
<body>
  <main>
    <h1 id="product-overview">AuraSound Studio Pro ANC Headphones</h1>
    <p>Engineered for creators, travelers, and remote teams, the AuraSound Studio Pro delivers reference-grade acoustic clarity with adaptive hybrid active noise cancellation that reduces ambient cabin noise by up to 44 dB.</p>
    <p>Price: $349.00 — In stock and eligible for free express shipping. Rated 4.8 out of 5 stars from 1,284 verified reviews.</p>
    <button id="add-to-cart">Add to Cart</button>
    <button id="buy-now">Buy Now</button>
    <button id="compare-models">Compare Models</button>

    <h2 id="noise-cancellation">Active Noise Cancellation</h2>
    <p>Eight beamforming microphones sample room and wind noise 48,000 times per second. Switch smoothly between Deep ANC for flights, Transparency Mode for natural conversations, and Focus Voice mode tuned to sharpen speech clarity on calls.</p>

    <h2 id="battery">Battery and Connectivity</h2>
    <p>Enjoy up to 45 hours of continuous wireless playback with ANC enabled, or 60 hours with ANC off. A 10-minute USB-C fast charge adds 5 full hours of listening time.</p>
    <p>Bluetooth 5.4 multipoint connects simultaneously to your laptop and phone with automatic switching. Lossless 24-bit / 96 kHz audio is supported directly over the included braided USB-C cable.</p>

    <h2 id="specs">Technical Specifications</h2>
    <ul>
      <li>Drivers: 40 mm custom bio-cellulose dynamic drivers (5 Hz – 40 kHz).</li>
      <li>Weight: 254 grams with memory-foam protein leather ear cushions.</li>
      <li>Microphones: 8-mic array with AI wind-noise suppression.</li>
      <li>Codecs: LDAC, aptX Adaptive, AAC, SBC, and USB-C lossless PCM.</li>
      <li>Colors: Midnight Obsidian, Titanium Mist, and Deep Cobalt.</li>
    </ul>

    <h2 id="pricing">Pricing and Bundles</h2>
    <p>Standard Edition includes the headphones, hard-shell travel case, USB-C cable, and 3.5 mm airline adapter for $349. The Creator Bundle adds a detachable boom mic and 2-year accidental damage protection for $399.</p>
    <p>Students and educators qualify for 15% off with verified email checkout.</p>

    <h2 id="shipping">Shipping and Returns</h2>
    <p>All orders placed before 2:00 PM PT ship the same business day via free express 2-day delivery across the US and Canada. Try AuraSound Studio Pro risk-free with a 30-day no-questions-asked return window and a 2-year limited hardware warranty.</p>

    <h2 id="reviews">Customer Reviews</h2>
    <p>Verified buyers praise the lightweight clamping force during 8-hour workdays, crystal-clear Zoom microphone isolation, and warm balanced bass. Over 92% of reviewers say battery life matches or exceeds the advertised 45 hours.</p>
    <button id="read-reviews">Read All Reviews</button>
  </main>
</body>
</html>`;

export const SAMPLE_PAGES: SamplePage[] = [
  {
    id: "api-docs",
    category: "Developer Docs",
    title: "CloudPulse REST API v3",
    description:
      "API authentication, quickstart guide, rate limits, pricing tiers, webhooks, and error codes.",
    url: "https://docs.cloudpulse.dev/api/v3",
    icon: "code",
    suggestedPrompts: [
      "Summarize this page",
      "What are the rate limits?",
      "Compare the pricing tiers",
      "How does authentication work?",
    ],
    page: extractFromHtml(API_DOCS_HTML, {
      url: "https://docs.cloudpulse.dev/api/v3",
      title: "CloudPulse REST API v3 Documentation",
      fetchedAt: "2026-12-28T00:00:00.000Z",
    }),
  },
  {
    id: "research-paper",
    category: "Research Paper",
    title: "VoiceDOM Accessibility Study",
    description:
      "Peer-reviewed paper on attention-guided speech interfaces, benchmarks, and 42-participant user study.",
    url: "https://journal.hci-research.org/papers/voicedom-2026",
    icon: "book",
    suggestedPrompts: [
      "Key takeaways",
      "What were the benchmark results?",
      "Explain the methodology simply",
      "What are the study limitations?",
    ],
    page: extractFromHtml(RESEARCH_PAPER_HTML, {
      url: "https://journal.hci-research.org/papers/voicedom-2026",
      title: "Attention-Guided Speech Interfaces for Accessible Web Navigation",
      fetchedAt: "2026-12-28T00:00:00.000Z",
    }),
  },
  {
    id: "ecommerce-product",
    category: "E-Commerce",
    title: "AuraSound Studio Pro",
    description:
      "Flagship ANC headphones ($349) with 45-hour battery, specs, bundles, shipping, and reviews.",
    url: "https://store.aurasound.example/studio-pro",
    icon: "shopping-bag",
    suggestedPrompts: [
      "How much does it cost?",
      "What is the battery life?",
      "Summarize customer reviews",
      "What is the return policy?",
    ],
    page: extractFromHtml(ECOMMERCE_HTML, {
      url: "https://store.aurasound.example/studio-pro",
      title: "AuraSound Studio Pro ANC Headphones",
      fetchedAt: "2026-12-28T00:00:00.000Z",
    }),
  },
];

export function getSampleById(id: string): SamplePage | undefined {
  return SAMPLE_PAGES.find((s) => s.id === id);
}
