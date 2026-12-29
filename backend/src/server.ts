import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import {
  extractFromHtml,
  extractFromPlainText,
  normalizePageContext,
} from "./extractor.js";
import {
  generateChatAnswer,
  generateLocalAnswer,
  getDefaultProvider,
  resolveProvider,
} from "./providers.js";
import { generatePageSuggestions } from "./retrieval.js";
import { SAMPLE_PAGES } from "./samples.js";
import {
  createCorsOptions,
  createRateLimiter,
  safeFetchUrl,
  sanitizeErrorMessage,
  securityHeaders,
  SsrfError,
  type SafeFetchOptions,
  type SafeFetchResult,
} from "./security.js";
import { SessionStore } from "./store.js";
import type {
  ChatMessage,
  HealthResponse,
  PageAction,
  PageContext,
  RequestedProvider,
} from "./types.js";
import { parseVoiceCommand } from "./voiceIntent.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const APP_VERSION = "1.0.0";

const PageElementSchema = z.object({
  id: z.string().max(120).optional(),
  type: z.enum(["heading", "link", "button", "input", "section", "text"]).optional(),
  label: z.string().max(500).optional(),
  selector: z.string().max(500).optional(),
  tagName: z.string().max(40).optional(),
  href: z.string().max(2048).optional(),
  inputType: z.string().max(40).optional(),
  level: z.number().int().min(1).max(6).optional(),
});

const PageChunkSchema = z.object({
  id: z.string().max(120).optional(),
  heading: z.string().max(500).optional(),
  level: z.number().int().min(1).max(6).optional(),
  text: z.string().max(20_000),
  selector: z.string().max(500).optional(),
  index: z.number().int().min(0).optional(),
  wordCount: z.number().int().min(0).optional(),
  elementIds: z.array(z.string().max(120)).optional(),
});

const PageContextSchema = z.object({
  url: z.string().max(2048).optional(),
  title: z.string().max(500).optional(),
  description: z.string().max(2000).optional(),
  html: z.string().max(2 * 1024 * 1024).optional(),
  text: z.string().max(1 * 1024 * 1024).optional(),
  fetchedAt: z.string().max(64).optional(),
  language: z.string().max(32).optional(),
  chunks: z.array(PageChunkSchema).max(200).optional(),
  elements: z.array(PageElementSchema).max(400).optional(),
  metadata: z.record(z.string().max(500)).optional(),
});

const ChatMessageSchema = z.object({
  id: z.string().max(120).optional(),
  role: z.enum(["user", "assistant", "system"]),
  content: z.string().max(12_000),
  timestamp: z.string().max(64).optional(),
});

const ProviderSchema = z.enum(["auto", "gemini", "openai", "local"]).optional();

const ExtractUrlBodySchema = z.object({
  url: z.string().min(1, "URL is required.").max(2048),
});

const IndexPageBodySchema = z.object({
  page: PageContextSchema,
  sessionId: z.string().max(128).optional(),
});

const ChatBodySchema = z.object({
  sessionId: z.string().max(128).optional(),
  message: z.string().trim().min(1, "Message is required.").max(4000),
  page: PageContextSchema.optional(),
  history: z.array(ChatMessageSchema).max(40).optional(),
  voiceMode: z.boolean().optional(),
  apiKey: z.string().max(512).optional(),
  provider: ProviderSchema,
});

const VoiceCommandBodySchema = z.object({
  transcript: z.string().trim().min(1, "Transcript is required.").max(2000),
  page: PageContextSchema.optional(),
});

const WsClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("init"),
    page: PageContextSchema.optional(),
    sessionId: z.string().max(128).optional(),
    provider: ProviderSchema,
    apiKey: z.string().max(512).optional(),
  }),
  z.object({
    type: z.literal("transcript"),
    text: z.string().max(4000),
    final: z.boolean(),
  }),
  z.object({
    type: z.literal("interrupt"),
  }),
  z.object({
    type: z.literal("ping"),
  }),
]);

export interface ServerOptions {
  webDistDir?: string;
  extensionZipPath?: string;
  fetcher?: (url: string, options?: SafeFetchOptions) => Promise<SafeFetchResult>;
  sessionStore?: SessionStore;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

function resolveDefaultWebDist(): string {
  if (process.env.WEB_DIST?.trim()) return path.resolve(process.env.WEB_DIST.trim());
  const candidates = [
    path.resolve(__dirname, "../../web/dist"),
    path.resolve(__dirname, "../../../web/dist"),
    path.resolve(process.cwd(), "web/dist"),
    path.resolve(process.cwd(), "../web/dist"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "index.html"))) return candidate;
  }
  return candidates[0];
}

function resolveDefaultExtensionZip(): string {
  if (process.env.EXTENSION_ZIP?.trim()) return path.resolve(process.env.EXTENSION_ZIP.trim());
  const candidates = [
    path.resolve(__dirname, "../../extension/chatweb-extension.zip"),
    path.resolve(__dirname, "../../../extension/chatweb-extension.zip"),
    path.resolve(process.cwd(), "extension/chatweb-extension.zip"),
    path.resolve(process.cwd(), "../extension/chatweb-extension.zip"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function readHeaderApiKey(req: Request): string | undefined {
  const value = req.headers["x-api-key"];
  if (typeof value === "string" && value.trim()) return value.trim();
  return undefined;
}

function readHeaderProvider(req: Request): RequestedProvider | undefined {
  const value = req.headers["x-provider"];
  if (value === "auto" || value === "gemini" || value === "openai" || value === "local") {
    return value;
  }
  return undefined;
}

function writeSseEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function sendWsJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function buildSpokenReply(reply: string): string {
  return reply
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/\*(.*?)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
}

function coercePageContext(raw: z.infer<typeof PageContextSchema> | undefined): PageContext | undefined {
  if (!raw) return undefined;
  return normalizePageContext(raw as Partial<PageContext>);
}

function formatHistory(raw: z.infer<typeof ChatMessageSchema>[] | undefined): ChatMessage[] {
  if (!raw?.length) return [];
  return raw.map((m, idx) => ({
    id: m.id ?? `hist-${idx}`,
    role: m.role,
    content: m.content,
    timestamp: m.timestamp ?? new Date().toISOString(),
  }));
}

function mergeActions(primary: PageAction[], secondary: PageAction[]): PageAction[] {
  const seen = new Set<string>();
  const out: PageAction[] = [];
  for (const action of [...primary, ...secondary]) {
    const key = `${action.type}|${action.targetSelector ?? ""}|${action.direction ?? ""}|${action.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(action);
  }
  return out;
}

function shouldRunDirectVoiceActionOnly(intent: string): boolean {
  return [
    "stop_speaking",
    "clear_highlights",
    "open_settings",
    "scroll_top",
    "scroll_bottom",
    "scroll_up",
    "scroll_down",
    "scroll_to",
    "highlight",
    "click",
    "click_confirm",
    "focus",
    "navigate",
  ].includes(intent);
}

export function createChatWebServer(options: ServerOptions = {}) {
  const startedAt = Date.now();
  const webDistDir = options.webDistDir ?? resolveDefaultWebDist();
  const extensionZipPath = options.extensionZipPath ?? resolveDefaultExtensionZip();
  const fetcher = options.fetcher ?? safeFetchUrl;
  const store = options.sessionStore ?? new SessionStore();

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use(securityHeaders);
  app.use(cors(createCorsOptions()));
  app.use(express.json({ limit: "4mb" }));

  const generalLimiter = createRateLimiter({
    windowMs: options.rateLimitWindowMs ?? 60_000,
    max: options.rateLimitMax ?? 120,
    keyPrefix: "api",
  });
  const extractLimiter = createRateLimiter({
    windowMs: options.rateLimitWindowMs ?? 60_000,
    max: options.rateLimitMax ? Math.min(options.rateLimitMax, 30) : 25,
    keyPrefix: "extract",
  });

  app.use("/api", generalLimiter);

  // GET /api/health
  app.get("/api/health", (_req, res) => {
    const payload: HealthResponse = {
      status: "ok",
      version: APP_VERSION,
      aiProvider: getDefaultProvider(),
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      features: {
        voiceWs: true,
        urlFetch: true,
        extensionDownload:
          process.env.VERCEL === "1" ||
          process.env.EXTENSION_DOWNLOAD_ENABLED === "true" ||
          fs.existsSync(extensionZipPath),
      },
    };
    res.json(payload);
  });

  // GET /api/samples
  app.get("/api/samples", (_req, res) => {
    res.json({ samples: SAMPLE_PAGES });
  });

  // GET /api/sessions/:id
  app.get("/api/sessions/:id", (req, res) => {
    const session = store.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: "Session not found or expired." });
      return;
    }
    res.json({
      sessionId: session.sessionId,
      pageTitle: session.pageTitle,
      pageUrl: session.pageUrl,
      messages: session.messages,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    });
  });

  // POST /api/extract-url
  app.post("/api/extract-url", extractLimiter, async (req, res) => {
    const parsed = ExtractUrlBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid URL payload." });
      return;
    }

    try {
      const result = await fetcher(parsed.data.url, {
        maxBytes: 2 * 1024 * 1024,
        timeoutMs: 10_000,
      });

      const page =
        result.contentType === "text/plain"
          ? extractFromPlainText(result.body, { url: result.finalUrl })
          : extractFromHtml(result.body, { url: result.finalUrl });

      res.json({ page, chunkCount: page.chunks.length });
    } catch (err) {
      if (err instanceof SsrfError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(502).json({
        error: `Failed to extract URL: ${sanitizeErrorMessage(err)}`,
      });
    }
  });

  // POST /api/page/index
  app.post("/api/page/index", (req, res) => {
    const parsed = IndexPageBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid page payload." });
      return;
    }

    const page = normalizePageContext(parsed.data.page as Partial<PageContext>);
    if (!page.chunks.length) {
      res.status(400).json({ error: "Page contains no extractable text content." });
      return;
    }

    const session = store.createOrGet(parsed.data.sessionId, page);
    const localSummary = generateLocalAnswer("Summarize this page", page, false);
    const suggestions = generatePageSuggestions(page);

    res.json({
      sessionId: session.sessionId,
      chunkCount: page.chunks.length,
      summary: localSummary.reply,
      suggestions,
    });
  });

  // POST /api/voice/command
  app.post("/api/voice/command", (req, res) => {
    const parsed = VoiceCommandBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? "Invalid voice command payload.",
      });
      return;
    }

    const page = coercePageContext(parsed.data.page);
    const result = parseVoiceCommand(parsed.data.transcript, page);
    res.json({
      isCommand: result.isCommand,
      intent: result.intent,
      actions: result.actions,
      spokenReply: result.spokenReply,
    });
  });

  // POST /api/chat
  app.post("/api/chat", async (req, res) => {
    const parsed = ChatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid chat payload." });
      return;
    }

    const { message, voiceMode = false } = parsed.data;
    const incomingPage = coercePageContext(parsed.data.page);
    const session = store.createOrGet(parsed.data.sessionId, incomingPage);
    const activePage = incomingPage ?? session.page;
    const history = parsed.data.history
      ? formatHistory(parsed.data.history)
      : session.messages;
    const apiKey = parsed.data.apiKey ?? readHeaderApiKey(req);
    const provider = parsed.data.provider ?? readHeaderProvider(req);

    try {
      const voiceCmd = parseVoiceCommand(message, activePage);
      let reply = "";
      let citations = [] as Awaited<ReturnType<typeof generateChatAnswer>>["citations"];
      let actions: PageAction[] = [];
      let usedProvider = resolveProvider(provider, apiKey).provider;
      let latencyMs = 0;

      if (voiceCmd.isCommand && shouldRunDirectVoiceActionOnly(voiceCmd.intent)) {
        const start = Date.now();
        reply = voiceCmd.spokenReply || voiceCmd.actions[0]?.label || "Done.";
        actions = voiceCmd.actions;
        usedProvider = "local";
        latencyMs = Date.now() - start;
      } else {
        const result = await generateChatAnswer({
          message,
          page: activePage,
          history,
          voiceMode,
          provider,
          apiKey,
        });
        reply = result.reply;
        citations = result.citations;
        actions = voiceCmd.isCommand
          ? mergeActions(voiceCmd.actions, result.actions)
          : result.actions;
        usedProvider = result.provider;
        latencyMs = result.latencyMs;
      }

      const suggestions = activePage
        ? generatePageSuggestions(activePage)
        : ["Load a sample page", "Extract a URL", "Paste article text"];

      const now = new Date().toISOString();
      store.appendMessages(session.sessionId, [
        {
          id: crypto.randomUUID(),
          role: "user",
          content: message,
          timestamp: now,
          voiceMode,
        },
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: reply,
          timestamp: now,
          citations,
          actions,
          voiceMode,
          provider: usedProvider,
        },
      ]);

      res.json({
        sessionId: session.sessionId,
        reply,
        citations,
        actions,
        suggestions,
        provider: usedProvider,
        latencyMs,
      });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
  });

  // POST /api/chat/stream (SSE)
  app.post("/api/chat/stream", async (req, res) => {
    const parsed = ChatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid chat payload." });
      return;
    }

    const { message, voiceMode = false } = parsed.data;
    const incomingPage = coercePageContext(parsed.data.page);
    const session = store.createOrGet(parsed.data.sessionId, incomingPage);
    const activePage = incomingPage ?? session.page;
    const history = parsed.data.history
      ? formatHistory(parsed.data.history)
      : session.messages;
    const apiKey = parsed.data.apiKey ?? readHeaderApiKey(req);
    const provider = parsed.data.provider ?? readHeaderProvider(req);

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const abortController = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const voiceCmd = parseVoiceCommand(message, activePage);
      let reply = "";
      let citations = [] as Awaited<ReturnType<typeof generateChatAnswer>>["citations"];
      let actions: PageAction[] = [];
      let usedProvider = resolveProvider(provider, apiKey).provider;
      let latencyMs = 0;

      if (voiceCmd.isCommand && shouldRunDirectVoiceActionOnly(voiceCmd.intent)) {
        const start = Date.now();
        reply = voiceCmd.spokenReply || voiceCmd.actions[0]?.label || "Done.";
        actions = voiceCmd.actions;
        usedProvider = "local";
        latencyMs = Date.now() - start;
        writeSseEvent(res, "token", { text: reply });
      } else {
        const result = await generateChatAnswer({
          message,
          page: activePage,
          history,
          voiceMode,
          provider,
          apiKey,
          signal: abortController.signal,
          onToken(chunk) {
            writeSseEvent(res, "token", { text: chunk });
          },
        });
        reply = result.reply;
        citations = result.citations;
        actions = voiceCmd.isCommand
          ? mergeActions(voiceCmd.actions, result.actions)
          : result.actions;
        usedProvider = result.provider;
        latencyMs = result.latencyMs;
      }

      if (abortController.signal.aborted) {
        res.end();
        return;
      }

      writeSseEvent(res, "citations", { citations });
      writeSseEvent(res, "actions", { actions });

      const suggestions = activePage ? generatePageSuggestions(activePage) : [];
      const now = new Date().toISOString();
      store.appendMessages(session.sessionId, [
        {
          id: crypto.randomUUID(),
          role: "user",
          content: message,
          timestamp: now,
          voiceMode,
        },
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: reply,
          timestamp: now,
          citations,
          actions,
          voiceMode,
          provider: usedProvider,
        },
      ]);

      writeSseEvent(res, "done", {
        sessionId: session.sessionId,
        reply,
        citations,
        actions,
        suggestions,
        provider: usedProvider,
        latencyMs,
      });
      res.end();
    } catch (err) {
      if (!abortController.signal.aborted) {
        writeSseEvent(res, "error", { message: sanitizeErrorMessage(err) });
      }
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Extension ZIP download
  app.get("/downloads/chatweb-extension.zip", (_req, res) => {
    if (!fs.existsSync(extensionZipPath)) {
      res.status(404).json({
        error: "Extension package not found. Run npm run package inside extension/.",
      });
      return;
    }
    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="chatweb-extension.zip"'
    );
    res.sendFile(extensionZipPath);
  });

  // Unknown API endpoints return 404 JSON
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });

  // Static web app serving + SPA fallback
  const indexHtmlPath = path.join(webDistDir, "index.html");
  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(webDistDir, { index: "index.html" }));
    app.use((req, res, next) => {
      if (
        req.method !== "GET" ||
        req.path.startsWith("/api/") ||
        req.path.startsWith("/ws/") ||
        req.path.startsWith("/downloads/")
      ) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  } else {
    app.get("/", (_req, res) => {
      res.json({
        name: "ChatWeb Backend API",
        version: APP_VERSION,
        status: "ok",
        hint: "Build web/ to serve the interactive UI, or call /api/health.",
      });
    });
  }

  // Global error handler (sanitized, handles malformed JSON bodies too)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && "body" in err) {
      res.status(400).json({ error: "Malformed JSON request body." });
      return;
    }
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: "/ws/voice",
    maxPayload: 2 * 1024 * 1024,
  });

  interface WsConnState {
    sessionId: string;
    page?: PageContext;
    provider?: RequestedProvider;
    apiKey?: string;
    activeAbort?: AbortController;
  }

  wss.on("connection", (ws) => {
    const initialSession = store.createOrGet();
    const state: WsConnState = {
      sessionId: initialSession.sessionId,
    };

    ws.on("message", async (rawData) => {
      let json: unknown;
      try {
        json = JSON.parse(rawData.toString("utf8"));
      } catch {
        sendWsJson(ws, { type: "error", message: "Invalid JSON message." });
        return;
      }

      const parsed = WsClientMessageSchema.safeParse(json);
      if (!parsed.success) {
        sendWsJson(ws, {
          type: "error",
          message: parsed.error.issues[0]?.message ?? "Invalid message payload.",
        });
        return;
      }

      const msg = parsed.data;

      if (msg.type === "ping") {
        sendWsJson(ws, { type: "pong" });
        return;
      }

      if (msg.type === "interrupt") {
        if (state.activeAbort) {
          state.activeAbort.abort();
          state.activeAbort = undefined;
        }
        sendWsJson(ws, { type: "interrupted" });
        sendWsJson(ws, { type: "status", state: "idle" });
        return;
      }

      if (msg.type === "init") {
        const page = coercePageContext(msg.page);
        const session = store.createOrGet(msg.sessionId ?? state.sessionId, page);
        state.sessionId = session.sessionId;
        state.page = page ?? session.page;
        state.provider = msg.provider;
        state.apiKey = msg.apiKey;

        const resolved = resolveProvider(state.provider, state.apiKey);
        sendWsJson(ws, {
          type: "ready",
          sessionId: state.sessionId,
          aiProvider: resolved.provider,
        });
        return;
      }

      if (msg.type === "transcript") {
        const text = msg.text.trim();
        if (!msg.final) {
          sendWsJson(ws, { type: "status", state: "listening" });
          return;
        }
        if (!text) {
          sendWsJson(ws, { type: "status", state: "idle" });
          return;
        }

        // Abort any previous in-flight generation
        if (state.activeAbort) {
          state.activeAbort.abort();
        }
        const abortController = new AbortController();
        state.activeAbort = abortController;

        sendWsJson(ws, { type: "status", state: "thinking" });

        try {
          const session = store.createOrGet(state.sessionId, state.page);
          const activePage = state.page ?? session.page;
          const voiceCmd = parseVoiceCommand(text, activePage);

          let reply = "";
          let citations = [] as Awaited<ReturnType<typeof generateChatAnswer>>["citations"];
          let actions: PageAction[] = [];
          let usedProvider = resolveProvider(state.provider, state.apiKey).provider;
          let latencyMs = 0;

          if (voiceCmd.isCommand && shouldRunDirectVoiceActionOnly(voiceCmd.intent)) {
            const start = Date.now();
            reply = voiceCmd.spokenReply || voiceCmd.actions[0]?.label || "Done.";
            actions = voiceCmd.actions;
            usedProvider = "local";
            latencyMs = Date.now() - start;
            if (!abortController.signal.aborted) {
              sendWsJson(ws, { type: "token", text: reply });
            }
          } else {
            const result = await generateChatAnswer({
              message: text,
              page: activePage,
              history: session.messages,
              voiceMode: true,
              provider: state.provider,
              apiKey: state.apiKey,
              signal: abortController.signal,
              onToken(chunk) {
                if (!abortController.signal.aborted) {
                  sendWsJson(ws, { type: "token", text: chunk });
                }
              },
            });
            reply = result.reply;
            citations = result.citations;
            actions = voiceCmd.isCommand
              ? mergeActions(voiceCmd.actions, result.actions)
              : result.actions;
            usedProvider = result.provider;
            latencyMs = result.latencyMs;
          }

          if (abortController.signal.aborted) {
            return;
          }

          const spokenReply = voiceCmd.isCommand && voiceCmd.spokenReply && shouldRunDirectVoiceActionOnly(voiceCmd.intent)
            ? voiceCmd.spokenReply
            : buildSpokenReply(reply);

          const now = new Date().toISOString();
          store.appendMessages(state.sessionId, [
            {
              id: crypto.randomUUID(),
              role: "user",
              content: text,
              timestamp: now,
              voiceMode: true,
            },
            {
              id: crypto.randomUUID(),
              role: "assistant",
              content: reply,
              timestamp: now,
              citations,
              actions,
              voiceMode: true,
              provider: usedProvider,
            },
          ]);

          sendWsJson(ws, {
            type: "result",
            reply,
            citations,
            actions,
            spokenReply,
            provider: usedProvider,
            latencyMs,
          });
          sendWsJson(ws, { type: "status", state: "idle" });
        } catch (err) {
          if (!abortController.signal.aborted) {
            sendWsJson(ws, {
              type: "error",
              message: sanitizeErrorMessage(err),
            });
            sendWsJson(ws, { type: "status", state: "idle" });
          }
        } finally {
          if (state.activeAbort === abortController) {
            state.activeAbort = undefined;
          }
        }
      }
    });

    ws.on("close", () => {
      if (state.activeAbort) {
        state.activeAbort.abort();
        state.activeAbort = undefined;
      }
    });
  });

  async function close(): Promise<void> {
    store.dispose();
    await new Promise<void>((resolve) => {
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close(() => {
        server.close(() => resolve());
      });
    });
  }

  return { app, server, wss, store, close };
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(__filename);
}

if (isDirectEntrypoint()) {
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? "0.0.0.0";
  const instance = createChatWebServer();

  instance.server.listen(port, host, () => {
    console.log(
      `[ChatWeb] Server v${APP_VERSION} listening on http://${host}:${port} (provider: ${getDefaultProvider()})`
    );
  });

  const shutdown = () => {
    console.log("[ChatWeb] Shutting down gracefully...");
    instance.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const vercelServer =
  !isDirectEntrypoint() && process.env.VERCEL === "1"
    ? createChatWebServer().server
    : undefined;

export default vercelServer;
