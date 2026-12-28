# ChatWeb API & WebSocket Contract

This document defines the canonical REST, Server-Sent Events (SSE), and WebSocket contract shared by `backend/`, `extension/`, and `web/`.

- **Default Local Base URL**: `http://localhost:8080`
- **Content-Type**: `application/json` (except SSE streams and zip download)
- **CORS**: Allows localhost origins, `chrome-extension://`, `moz-extension://`, and any origins in `CORS_ORIGINS`.
- **Error Format**: Safe JSON errors without stack traces or secret leakage:
  ```json
  { "error": "Human-readable error message" }
  ```

---

## Core Types

### `PageChunk`
```ts
interface PageChunk {
  id: string;
  heading?: string;
  level?: number;
  text: string;
  selector: string;
  index: number;
  wordCount: number;
  elementIds?: string[];
}
```

### `PageElement`
```ts
interface PageElement {
  id: string;
  type: "heading" | "link" | "button" | "input" | "section" | "text";
  label: string;
  selector: string;
  tagName?: string;
  href?: string;
  inputType?: string;
  level?: number;
}
```

### `PageContext`
```ts
interface PageContext {
  url: string;
  title: string;
  description?: string;
  html?: string;
  text: string;
  fetchedAt: string;
  language?: string;
  chunks: PageChunk[];
  elements: PageElement[];
  metadata?: Record<string, string>;
}
```

### `Citation`
```ts
interface Citation {
  id: string;
  chunkId: string;
  quote: string;
  selector: string;
  heading?: string;
  score: number;
}
```

### `PageAction`
```ts
interface PageAction {
  type:
    | "scroll"
    | "highlight"
    | "click"
    | "focus"
    | "read_aloud"
    | "clear_highlights"
    | "summarize"
    | "navigate"
    | "open_settings"
    | "stop_speaking";
  label: string;
  targetSelector?: string;
  targetText?: string;
  value?: string;
  direction?: "up" | "down" | "top" | "bottom";
  amount?: number;
  url?: string;
  requiresConfirm?: boolean;
  confirmMessage?: string;
  chunkId?: string;
}
```

### `ChatMessage`
```ts
interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: string;
  citations?: Citation[];
  actions?: PageAction[];
  voiceMode?: boolean;
  provider?: "gemini" | "openai" | "local";
}
```

### `SamplePage`
```ts
interface SamplePage {
  id: string;
  category: string;
  title: string;
  description: string;
  url: string;
  icon: string;
  suggestedPrompts: string[];
  page: PageContext; // HTML lives in page.html
}
```

---

## REST Endpoints

### 1. `GET /api/health`

Returns server readiness, active default AI provider, uptime, and feature flags.

**Response `200 OK`**
```json
{
  "status": "ok",
  "version": "1.0.0",
  "aiProvider": "local",
  "uptimeSec": 42,
  "features": {
    "voiceWs": true,
    "urlFetch": true,
    "extensionDownload": true
  }
}
```

---

### 2. `POST /api/extract-url`

Fetches and extracts a public `http://` or `https://` URL into a `PageContext`. Protected by SSRF validation (blocks loopback, private IPv4/IPv6, link-local `169.254.169.254`, non-HTTP(S) protocols), request timeout, and 2 MB body size cap.

**Request**
```json
{ "url": "https://example.com/article" }
```

**Response `200 OK`**
```json
{
  "page": { "...": "PageContext" },
  "chunkCount": 14
}
```

**Error Responses**: `400` / `403` for invalid or blocked URLs, `413` if over size cap, `502`/`504` on upstream fetch failure or timeout.

---

### 3. `POST /api/page/index`

Indexes a client-supplied `PageContext` into an in-memory session and returns a brief summary plus suggested starter questions.

**Request**
```json
{ "page": { "...": "PageContext" }, "sessionId": "optional" }
```

**Response `200 OK`**
```json
{
  "sessionId": "sess_abc123",
  "chunkCount": 14,
  "summary": "Concise grounded summary of the page...",
  "suggestions": [
    "What are the main takeaways?",
    "Summarize the pricing section"
  ]
}
```

---

### 4. `POST /api/chat`

Runs a grounded Q&A or voice turn against the provided `page` or stored `sessionId`.

**Request**
```json
{
  "sessionId": "sess_abc123",
  "message": "What are the API rate limits?",
  "page": { "...": "optional PageContext" },
  "history": [],
  "voiceMode": false,
  "apiKey": "optional BYOK key (never logged)",
  "provider": "auto | gemini | openai | local"
}
```

**Response `200 OK`**
```json
{
  "sessionId": "sess_abc123",
  "reply": "Grounded answer text...",
  "citations": [
    {
      "id": "cit-1",
      "chunkId": "chunk-4",
      "quote": "Standard tier allows 1,000 requests per minute.",
      "selector": "[data-chatweb-id=\"chunk-4\"]",
      "heading": "Rate Limits",
      "score": 0.92
    }
  ],
  "actions": [
    {
      "type": "highlight",
      "targetSelector": "[data-chatweb-id=\"chunk-4\"]",
      "label": "Highlighted Rate Limits"
    }
  ],
  "suggestions": ["How do I request a higher quota?"],
  "provider": "local",
  "latencyMs": 12
}
```

---

### 5. `POST /api/chat/stream`

Same request payload as `POST /api/chat`. Streams **Server-Sent Events** (`Content-Type: text/event-stream`).

**SSE Events**
| Event | Data Payload |
| :--- | :--- |
| `token` | `{ "text": "partial token " }` |
| `citations` | `{ "citations": [ ...Citation ] }` |
| `actions` | `{ "actions": [ ...PageAction ] }` |
| `done` | `{ "sessionId": "...", "reply": "...", "citations": [ ...Citation ], "actions": [ ...PageAction ], "suggestions": [...], "provider": "local", "latencyMs": 18 }` |
| `error` | `{ "message": "Safe error message" }` |

Example stream frame:
```text
event: token
data: {"text":"Standard tier allows "}
```

---

### 6. `POST /api/voice/command`

Parses a natural-language spoken transcript into structured page actions without needing a full LLM turn.

**Request**
```json
{
  "transcript": "scroll to pricing",
  "page": { "...": "optional PageContext" }
}
```

**Response `200 OK`**
```json
{
  "isCommand": true,
  "intent": "scroll",
  "actions": [
    {
      "type": "scroll",
      "targetSelector": "#pricing",
      "targetText": "pricing",
      "label": "Scroll to Pricing"
    }
  ],
  "spokenReply": "Scrolling to Pricing."
}
```

---

### 7. `GET /api/samples`

Returns the 3 built-in demo sample webpages (API Documentation, Research Paper Article, E-Commerce Product Page).

**Response `200 OK`**
```json
{
  "samples": [ "...SamplePage" ]
}
```

---

### 8. `GET /api/sessions/:id`

Retrieves metadata and conversation history for a stored session.

**Response `200 OK`**
```json
{
  "sessionId": "sess_abc123",
  "pageTitle": "Acme API Reference",
  "pageUrl": "https://docs.example.com",
  "messages": [ "...ChatMessage" ],
  "createdAt": "2026-12-28T00:00:00.000Z",
  "updatedAt": "2026-12-28T00:01:00.000Z"
}
```

Returns `404` JSON if session is missing or expired.

---

### 9. `GET /downloads/chatweb-extension.zip`

Serves the packaged Manifest V3 browser extension zip (`Content-Type: application/zip`, `Content-Disposition: attachment`). Returns `404` JSON if the artifact has not been built.

---

## WebSocket Endpoint: `WS /ws/voice`

Full-duplex JSON message protocol for real-time voice interaction, streaming tokens, and barge-in interruption.

### Client → Server Messages

| `type` | Fields | Description |
| :--- | :--- | :--- |
| `init` | `{ type: "init", page?, sessionId?, provider?, apiKey? }` | Initialize or update session context |
| `transcript` | `{ type: "transcript", text: string, final: boolean }` | Send interim or final speech transcript |
| `interrupt` | `{ type: "interrupt" }` | Cancel in-flight generation (barge-in) |
| `ping` | `{ type: "ping" }` | Keepalive ping |

### Server → Client Messages

| `type` | Fields | Description |
| :--- | :--- | :--- |
| `ready` | `{ type: "ready", sessionId: string, aiProvider: string }` | Confirms session ready |
| `status` | `{ type: "status", state: string }` | Pipeline state updates (`listening`, `thinking`, `speaking`, `idle`) |
| `token` | `{ type: "token", text: string }` | Streamed response token |
| `result` | `{ type: "result", reply, citations, actions, spokenReply, provider, latencyMs }` | Final grounded response with actions & citations |
| `interrupted` | `{ type: "interrupted" }` | Confirms barge-in cancellation |
| `pong` | `{ type: "pong" }` | Reply to `ping` |
| `error` | `{ type: "error", message: string }` | Safe error message |
