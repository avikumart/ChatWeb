# ChatWeb Browser Extension (Manifest V3)

Cross-browser Manifest V3 extension that lets you talk to any website with voice commands, grounded AI chat, clickable citations, a Shadow DOM floating Voice HUD, and safe on-page actions.

## Features

- **Side Panel Chat & Voice UI** (`Chrome`, `Edge`, `Brave`, `Arc`) with dark/light theme, animated voice orb, push-to-talk + hands-free continuous voice mode, streaming replies, and clickable citation pills that scroll & highlight exact passages on the active tab.
- **Floating Voice HUD** injected via isolated Shadow DOM — toggle anywhere with **`Alt+Shift+V`**.
- **Pure DOM Readability Extractor** stripping scripts, styles, nav/footer boilerplate, ads, and hidden elements while building heading-aware chunks and unique `data-chatweb-id` selectors.
- **Safe Action Confirmation Guard** — never auto-clicks or auto-submits destructive, payment, checkout, or password forms; displays an isolated confirmation toast first.
- **Minimal Permissions** — uses `sidePanel`, `activeTab`, `scripting`, `storage`, and `contextMenus` with `optional_host_permissions` instead of broad always-on host access.
- **Backend & BYOK Support** — defaults to `http://localhost:8080` and supports any deployed Cloud Run URL plus optional Gemini/OpenAI API keys.

## Build, Test & Package

```bash
cd extension
npm install
npm run build     # Generates PNG icons and bundles MV3 output into dist/
npm run package   # Creates chatweb-extension.zip from dist/
npm test          # Runs Vitest + jsdom unit and manifest tests
npm run typecheck # Runs TypeScript strict check
```

## Load Unpacked (Chrome / Edge / Brave / Arc)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `extension/dist/`.
4. Click the ChatWeb icon or press **`Alt+Shift+V`** on any webpage.

## Firefox MV3 Compatibility

Chromium MV3 uses `side_panel`, whereas Firefox MV3 uses `sidebar_action` and `background.scripts`. Use `manifest.firefox.json` as the manifest replacement when packaging for Firefox 115+.

## Permissions Justification

| Permission | Why it is needed |
| --- | --- |
| `sidePanel` | Opens the persistent ChatWeb chat & voice UI alongside any webpage. |
| `activeTab` | Grants temporary access to the current tab only when the user invokes ChatWeb. |
| `scripting` | Injects the self-contained content script (`content.js`) on demand for extraction, highlights, and the Voice HUD. |
| `storage` | Persists backend URL, AI provider, voice options, and theme across sessions. |
| `contextMenus` | Adds "Ask ChatWeb about selection" when text is highlighted. |
