# ChatWeb Architecture

ChatWeb is organized as three independently buildable and testable TypeScript packages (`backend/`, `extension/`, `web/`) unified behind a single production container for Google Cloud Run.

## System Overview

```mermaid
flowchart TB
  subgraph Browser["User Browser"]
    subgraph WebApp["Web Demo Studio (web/)"]
      PV["PageViewer\n(DOMPurify sanitized)"]
      VO["VoiceOrb\n(Web Audio + Web Speech)"]
      CP["ChatPanel\n(Streaming + Citations)"]
    end

    subgraph Extension["MV3 Extension (extension/)"]
      SP["Side Panel UI"]
      POP["Quick-Launch Popup"]
      SW["Background Service Worker"]
      CS["Content Script\n(DOM Extractor + Safe Action Executor)"]
      HUD["Shadow DOM Voice HUD\n(Alt+Shift+V)"]
    end
  end

  subgraph Server["Single Runtime Container (backend/dist/server.js)"]
    Express["Express HTTP Server (:8080)"]
    WSHub["WebSocket Hub (/ws/voice)"]
    Sec["Security Middleware\nSSRF · CORS · Rate Limit · Headers"]
    Extractor["HTML/Text Extractor\n(Heading-Aware Chunking)"]
    BM25["BM25 / TF-IDF Retriever\n(Quotes + Selectors)"]
    Intent["Voice Intent Parser\n(Structured PageAction[])"]
    Store["In-Memory Session Store\n(TTL + Max Bound)"]
    AIRouter["AI Provider Router"]
  end

  subgraph AI["Inference Backends"]
    Local["Local Grounded Engine\n(Zero API Keys)"]
    Gemini["Gemini REST API"]
    OpenAI["OpenAI REST API"]
  end

  CP -->|REST / SSE| Express
  VO <-->|WS| WSHub
  SP -->|REST / SSE| Express
  SP <-->|WS| WSHub
  SP <-->|chrome.runtime| SW <--> CS
  CS --- HUD

  Express --> Sec
  Sec --> Extractor --> BM25
  Express --> Intent
  Express --> Store
  WSHub --> Intent
  WSHub --> AIRouter
  Express --> AIRouter
  AIRouter --> Local
  AIRouter --> Gemini
  AIRouter --> OpenAI
```

## Components

### 1. Backend (`backend/`)

- **Runtime**: Node.js 24, TypeScript compiled to `backend/dist/`, Express, `ws`, `zod`, `cors`.
- **Security (`src/security.ts`)**:
  - **SSRF validator** for `POST /api/extract-url`: enforces `http:` / `https:` only, resolves DNS and blocks loopback (`127.0.0.0/8`, `::1`), RFC 1918 private ranges, link-local / cloud metadata (`169.254.169.254`, `fe80::/10`), and non-routable addresses.
  - **CORS**: allows localhost dev origins, `chrome-extension://`, `moz-extension://`, and any origins configured via `CORS_ORIGINS`.
  - **Headers & rate limiting**: sets `X-Content-Type-Options`, `Referrer-Policy`, sanitizes error payloads (never leaks stack traces or API keys), and applies IP-based rate limiting.
- **Extraction & Retrieval (`src/extractor.ts`, `src/retrieval.ts`)**:
  - Produces a `PageContext` containing heading-aware `PageChunk[]` with stable selectors and interactive `PageElement[]` (links, buttons, inputs, headings).
  - Pure TypeScript BM25/TF-IDF ranking selects the top chunks and attaches grounded `Citation[]` with exact quotes and CSS selectors.
- **Voice Intent Parser (`src/voiceIntent.ts`)**:
  - Detects navigation, scrolling, highlighting, clear highlights, click/focus, read aloud, summarize, and settings intents.
  - Returns structured `PageAction[]`. Form submissions and destructive/sensitive actions are flagged `requiresConfirm: true`.
- **AI Provider Router (`src/providers.ts`)**:
  - Supports `gemini`, `openai`, and `local`.
  - Falls back cleanly to `local` grounded extractive Q&A and summarization when no API keys are configured.
  - Streams tokens uniformly to both SSE (`POST /api/chat/stream`) and WebSocket (`WS /ws/voice`).
- **Session Store (`src/store.ts`)**:
  - In-memory map with configurable TTL expiration and max-session eviction.
- **Static & Artifact Serving (`src/server.ts`)**:
  - Serves `web/dist/` (via `WEB_DIST` env or relative path) with SPA fallback excluding `/api`, `/ws`, and `/downloads`.
  - Serves `/downloads/chatweb-extension.zip` (via `EXTENSION_ZIP` env or relative path), returning JSON `404` if missing.

### 2. Cross-Browser MV3 Extension (`extension/`)

- **Manifest V3 (`manifest.json`)**: minimal permissions (`sidePanel`, `activeTab`, `scripting`, `storage`, `contextMenus`), keyboard command `Alt+Shift+V` (`toggle-voice-hud`), and Firefox MV3 sidebar compatibility notes.
- **Content Script (`src/content/`)**:
  - Readability-style DOM extractor stripping scripts/styles/hidden elements and tagging elements with `data-chatweb-id`.
  - Safe action executor implementing smooth scrolling, animated auto-fading citation highlights, confirmation toast guards for `requiresConfirm` actions, and an isolated Shadow DOM Voice HUD pill.
  - Double-injection guard.
- **Background Worker (`src/background/service-worker.ts`)**:
  - Context menu (`"Ask ChatWeb about selection"`), side panel open behavior, shortcut forwarding, and persistent settings (`backendUrl` defaulting to `http://localhost:8080`).
- **UI (`src/sidepanel/`, `src/popup/`)**:
  - Dark/light theme side panel with animated voice orb, push-to-talk & continuous modes, streaming chat with clickable citation pills, quick prompt chips, and settings drawer.
  - Quick-launch popup with connection status pill.

### 3. Interactive Demo Web App (`web/`)

- **Stack**: React + Vite + TypeScript with custom CSS design system (dark-first with light toggle).
- **Security**: All rendered HTML content in `PageViewer` is strictly sanitized via DOMPurify prior to rendering.
- **Resilient Transport**: Connects to `WS /ws/voice` for low-latency voice turns and falls back automatically to SSE `POST /api/chat/stream` (and `POST /api/chat`) if WebSocket disconnects.
- **Browser Voice Fallback**: Uses Web Speech API (`SpeechRecognition` + `speechSynthesis`) and Web Audio API waveform analysis, degrading gracefully to synthetic orb animation and text input on unsupported browsers.

## Data Flow: Voice Turn with Citation Highlight

```mermaid
sequenceDiagram
  actor User
  participant UI as Web App / Extension Side Panel
  participant WS as Backend /ws/voice
  participant Intent as Voice Intent Parser
  participant Ret as BM25 Retriever
  participant AI as AI Provider Router
  participant Page as Active Page / PageViewer

  User->>UI: Speak query or command
  UI->>WS: { type: "transcript", text, final: true }
  WS->>Intent: Check for direct voice command
  WS->>Ret: Retrieve top relevant PageChunks
  WS->>AI: Stream grounded answer
  AI-->>WS: token chunks
  WS-->>UI: { type: "token", text }
  WS-->>UI: { type: "result", reply, citations, actions, spokenReply }
  UI->>Page: Execute safe PageAction[] (scroll / highlight)
  UI->>User: Speak spokenReply via TTS (supports barge-in interrupt)
```

## Packaging & Deployment Topology

The multi-stage `Dockerfile` (based on `node:24-slim`) executes:
1. `web-builder`: builds `web/dist/`
2. `extension-builder`: builds `extension/dist/` and packages `extension/chatweb-extension.zip`
3. `backend-builder`: compiles `backend/dist/`
4. `backend-deps`: installs production-only dependencies for `backend/`
5. `runtime`: copies only compiled outputs and prod deps, runs as non-root `node` user on `PORT=8080`, and exposes a native Node `fetch` `HEALTHCHECK` against `/api/health`.

On **Google Cloud Run**, `--session-affinity` keeps WebSocket connections pinned to an instance while `--timeout=300` supports long-lived voice and SSE streams.
