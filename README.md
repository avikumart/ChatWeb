# ChatWeb

**Talk to any website.** ChatWeb is a voice-first web interface and cross-browser Manifest V3 extension that lets you ask questions, summarize pages, highlight citations, and navigate any webpage by voice or text — working out of the box with zero API keys required.

![Node.js 24](https://img.shields.io/badge/node-24.x-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![Manifest V3](https://img.shields.io/badge/Extension-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![Cloud Run](https://img.shields.io/badge/Deploy-Google%20Cloud%20Run-4285F4?logo=googlecloud&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)

---

## Key Features

- **Voice-First Interaction**: Push-to-talk and hands-free continuous modes with live transcript, barge-in interruption, and TTS playback (Web Speech API + Web Audio API waveform).
- **Grounded Answers & Clickable Citations**: Heading-aware extraction + pure TypeScript BM25/TF-IDF retrieval returns exact quotes and selectors. Clicking a citation smoothly scrolls to and highlights the passage on the page.
- **Pluggable AI Providers (Zero-Key Local Fallback)**: Works immediately with the built-in `local` grounded extractive Q&A & summarization engine, or upgrade seamlessly to **Gemini** or **OpenAI** via server environment variables or optional BYOK key.
- **Interactive Demo Web App (`web/`)**: Split-pane studio with built-in sample pages (API Docs, Research Paper, E-Commerce Product), SSRF-safe live URL extraction, and paste-content mode.
- **Cross-Browser MV3 Extension (`extension/`)**: Side panel, quick-launch popup, isolated Shadow DOM floating Voice HUD (`Alt+Shift+V`), and safety confirmation guards for destructive/form-submit actions.
- **Production Hardened**: SSRF protection (blocking loopback, private IPv4/IPv6, link-local metadata `169.254.169.254`, non-HTTP(S) schemes), DOMPurify HTML sanitization, rate limiting, CORS controls, and a non-root multi-stage Docker container.

---

## Architecture

```mermaid
flowchart LR
  subgraph Client["Clients"]
    Web["Web Demo App\n(React + Vite + Web Speech API)"]
    Ext["Browser Extension (MV3)\nSide Panel · Popup · Shadow HUD"]
  end

  subgraph Backend["ChatWeb Backend (Node.js 24 + Express + ws)"]
    API["REST API\n/api/health · /api/extract-url\n/api/page/index · /api/chat\n/api/chat/stream · /api/voice/command\n/api/samples · /api/sessions/:id"]
    WS["WebSocket Hub\n/ws/voice"]
    Static["Static & Downloads\nweb/dist · chatweb-extension.zip"]
    Sec["Security Layer\nSSRF Guard · CORS · Rate Limit"]
    ExtMod["HTML Extractor &\nBM25 Retriever"]
    Intent["Voice Intent Parser\nStructured PageAction[]"]
    Store["In-Memory Session Store\nTTL + Max Bounds"]
    Router["AI Provider Router"]
  end

  subgraph Providers["AI Engines"]
    Local["Local Grounded\n(Zero API Keys)"]
    Gemini["Google Gemini API"]
    OpenAI["OpenAI API"]
  end

  Web -->|HTTPS / SSE| API
  Web <-->|WS| WS
  Ext -->|HTTPS / SSE| API
  Ext <-->|WS| WS
  API --> Sec --> ExtMod
  API --> Intent
  API --> Store
  WS --> Intent
  WS --> Router
  API --> Router
  Router --> Local
  Router --> Gemini
  Router --> OpenAI
```

For full design details, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
For exact request/response schemas, see [docs/API_CONTRACT.md](docs/API_CONTRACT.md).

---

## Quickstart (Local Development)

### Prerequisites

- **Node.js 24+** (`node -v`)
- **npm 10+** (`npm -v`)

### 1. Install all packages

```bash
npm run install:all
```

### 2. Configure environment (optional)

```bash
cp .env.example .env
```

Leave `GEMINI_API_KEY` and `OPENAI_API_KEY` blank to use the built-in zero-key **local grounded** engine.

### 3. Run in development mode

```bash
npm run dev
```

This starts:
- Backend server: `http://localhost:8080`
- Web demo (Vite dev server with `/api` and `/ws` proxy): `http://localhost:5173`

### 4. Build, package, and run all tests

```bash
npm run build:all
npm run test:all
```

To run the production bundle locally (single server serving API, WS, web UI, and extension download):

```bash
npm start
# Open http://localhost:8080
```

---

## Browser Extension Installation (MV3)

The extension supports **Chrome, Edge, Brave, Arc**, and includes MV3 `sidebar_action` notes/compatibility for **Firefox**.

### Option A: Download from a running ChatWeb server

1. Open `http://localhost:8080` (or your Cloud Run URL) and click **Install Extension**, or download `/downloads/chatweb-extension.zip`.
2. Unzip `chatweb-extension.zip` into a local folder.
3. Load unpacked in your browser (steps below).

### Option B: Build from source

```bash
npm run build:extension
npm run package:ext
# Output: extension/dist/ (unpacked) and extension/chatweb-extension.zip
```

### Load Unpacked (3 Steps)

1. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the `extension/dist/` folder (or the unzipped download folder).

**Keyboard Shortcut:** Press `Alt+Shift+V` to toggle the floating Voice HUD on any webpage.
**Backend URL:** Defaults to `http://localhost:8080` and can be changed in the Side Panel settings drawer to point at your deployed Cloud Run URL.

---

## API Endpoints

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Health check, active AI provider, uptime, and feature flags |
| `POST` | `/api/extract-url` | SSRF-safe HTML extraction (timeout + 2 MB size cap) |
| `POST` | `/api/page/index` | Index a `PageContext` into a session and return summary + suggestions |
| `POST` | `/api/chat` | Grounded chat response with citations and `PageAction[]` |
| `POST` | `/api/chat/stream` | Server-Sent Events (`token`, `citations`, `actions`, `done`, `error`) |
| `POST` | `/api/voice/command` | Parse a spoken transcript into structured page navigation/UI actions |
| `GET` | `/api/samples` | Built-in sample pages (API Docs, Research Paper, E-Commerce Product) |
| `GET` | `/api/sessions/:id` | Retrieve stored session metadata and message history |
| `WS` | `/ws/voice` | Full-duplex voice session (`init`, `transcript`, `interrupt`, `ping`) |
| `GET` | `/downloads/chatweb-extension.zip` | Download the packaged MV3 extension zip |

Full schemas and event formats: [docs/API_CONTRACT.md](docs/API_CONTRACT.md).

---

## Voice Commands

| Say… | Intent | Action Executed |
| :--- | :--- | :--- |
| "Scroll down" / "Scroll up" | `scroll` | Smoothly scrolls viewport down or up |
| "Go to top" / "Scroll to bottom" | `scroll` | Jumps smoothly to top or bottom of page |
| "Scroll to pricing" | `scroll` | Scrolls to matching heading/section selector |
| "Highlight rate limits" | `highlight` | Pulses an animated highlight overlay on matching passage |
| "Clear highlights" | `clear_highlights` | Removes all active highlight overlays |
| "Click sign up" / "Open docs" | `click` | Focuses/clicks matching button or link (asks confirmation for risky/submit actions) |
| "Read this aloud" / "Read overview" | `read_aloud` | Speaks the active page or section via TTS |
| "Summarize this page" | `summarize` | Generates a concise grounded summary with citations |
| "Open settings" | `open_settings` | Opens the settings drawer |
| "Stop" / "Cancel" | `interrupt` | Cancels TTS playback and active streaming generation |

---

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `8080` | HTTP/WebSocket listen port (auto-injected by Cloud Run) |
| `NODE_ENV` | `development` | `development`, `production`, or `test` |
| `GEMINI_API_KEY` | *(empty)* | Enables Google Gemini provider |
| `OPENAI_API_KEY` | *(empty)* | Enables OpenAI provider |
| `AI_PROVIDER` | `auto` | Optional override: `auto`, `gemini`, `openai`, or `local` |
| `CORS_ORIGINS` | `localhost` + extensions | Comma-separated extra allowed origins |
| `WEB_DIST` | `web/dist` | Path to built web frontend directory |
| `EXTENSION_ZIP` | `extension/chatweb-extension.zip` | Path to packaged extension zip |
| `SESSION_TTL_MS` | `3600000` | In-memory session TTL in milliseconds |
| `MAX_SESSIONS` | `500` | Maximum concurrent sessions retained |
| `EXTRACT_TIMEOUT_MS` | `10000` | Fetch timeout for `/api/extract-url` |
| `EXTRACT_MAX_BYTES` | `2097152` | Max response body size (2 MB) for `/api/extract-url` |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate limiter window in milliseconds |
| `RATE_LIMIT_MAX` | `120` | Max requests per IP per window |

---

## Docker & Google Cloud Run Deployment

### Run with Docker (Full Stack)

Run the entire stack (backend API + `/ws/voice` + built React UI + downloadable MV3 extension ZIP) with no local Node.js required:

```bash
./scripts/docker-setup.sh
# or via npm / docker compose:
npm run docker:up
docker compose up --build
```

Useful flags:
- `./scripts/docker-setup.sh --backend-only` — start only the API + `/ws/voice` container (`--profile backend-only`).
- `./scripts/docker-setup.sh --extract-ext` — copy the packaged `chatweb-extension.zip` out to `./extension/`.
- `./scripts/docker-setup.sh --test` — run backend unit & integration tests inside Docker.
- `./scripts/docker-setup.sh --logs` / `--down` — tail logs or stop the stack.

### Backend-Only Docker Install & Management

Use [`scripts/docker-backend.sh`](scripts/docker-backend.sh) with [`backend/Dockerfile`](backend/Dockerfile) to install, run, inspect, and test the backend API independently:

```bash
./scripts/docker-backend.sh install   # Bootstrap .env (if missing) & build chatweb-backend:local
./scripts/docker-backend.sh start     # Start hardened read-only container & wait for /api/health
./scripts/docker-backend.sh status    # Container status + live /api/health JSON
./scripts/docker-backend.sh logs      # Follow container logs
./scripts/docker-backend.sh test      # Run backend test suite inside Docker (--target test)
./scripts/docker-backend.sh stop      # Stop and remove container (also: restart, clean)
```

For multi-architecture images (`linux/amd64,linux/arm64`), use `./scripts/docker-buildx.sh [full|backend] [tag]` (set `PUSH=1` to push to a registry).

#### Passing API Keys & Troubleshooting
- **API keys:** Copy `.env.example` to `.env` (never committed) and set `GEMINI_API_KEY` or `OPENAI_API_KEY`. The scripts mount `.env` at runtime via `--env-file` and never bake keys into image layers.
- **Docker daemon stopped:** Start Docker Desktop on macOS (`open -a Docker`) or `sudo systemctl start docker` on Linux.
- **Port `8080` in use:** Override with `PORT=8081 ./scripts/docker-setup.sh` or `PORT=8081 ./scripts/docker-backend.sh start`.
- **Apple Silicon targeting Cloud Run:** Pass `PLATFORM=linux/amd64 ./scripts/docker-backend.sh install` or use `./scripts/docker-buildx.sh`.

### Local Docker Build (Manual)

```bash
docker build -t chatweb:local .
docker run --rm -p 8080:8080 chatweb:local
```

### Deploy to Cloud Run (Idempotent Script)

Requires the [Google Cloud CLI (`gcloud`)](https://cloud.google.com/sdk/docs/install), an authenticated account (`gcloud auth login`), and a configured GCP project (`gcloud config set project <PROJECT_ID>`).

```bash
PROJECT_ID=your-gcp-project REGION=us-central1 ./deploy/cloudrun.sh
```

The script enables required APIs (`run`, `cloudbuild`, `artifactregistry`), ensures the Artifact Registry repository exists, submits `cloudbuild.yaml` to build & push the multi-stage container image, and deploys to Cloud Run with `--allow-unauthenticated`, `--session-affinity`, and `--timeout=300` for WebSockets and SSE.

Optional Secret Manager bindings:

```bash
PROJECT_ID=your-gcp-project \
GEMINI_SECRET=chatweb-gemini-key \
OPENAI_SECRET=chatweb-openai-key \
./deploy/cloudrun.sh
```

---

## Repository Structure

```text
ChatWeb/
├── backend/              # Node.js 24 + TypeScript Express/WS backend, extractor, BM25, AI router
├── extension/            # Cross-browser Manifest V3 extension + Shadow DOM Voice HUD + packager
├── web/                  # React + Vite interactive demo studio & live webpage viewer
├── deploy/cloudrun.sh    # Idempotent Cloud Run deployment script
├── docs/                 # Architecture & exact REST/WS API contract
├── .github/workflows/    # GitHub Actions CI (backend, extension, web, Docker build)
├── Dockerfile            # Multi-stage node:24-slim production container
├── cloudbuild.yaml       # Google Cloud Build pipeline
├── .env.example          # Environment variable template
└── package.json          # Workspace convenience scripts
```

---

## License

MIT
