import type {
  AIProvider,
  ChatRequest,
  ChatResponse,
  Citation,
  ExtractUrlResponse,
  HealthResponse,
  IndexPageResponse,
  PageAction,
  PageContext,
  ResolvedProvider,
  SamplesResponse,
  VoiceCommandResponse,
  WsClientMessage,
  WsServerMessage,
} from "../types";

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function buildApiUrl(path: string, baseUrl = ""): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  if (!baseUrl) return normalizedPath;
  return `${baseUrl.replace(/\/+$/, "")}${normalizedPath}`;
}

export function buildWsUrl(path = "/ws/voice", baseUrl = ""): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  if (baseUrl) {
    const trimmed = baseUrl.replace(/\/+$/, "");
    if (trimmed.startsWith("https://")) {
      return `wss://${trimmed.slice("https://".length)}${normalizedPath}`;
    }
    if (trimmed.startsWith("http://")) {
      return `ws://${trimmed.slice("http://".length)}${normalizedPath}`;
    }
    return `${trimmed}${normalizedPath}`;
  }
  if (typeof window === "undefined") {
    return `ws://localhost:8080${normalizedPath}`;
  }
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}${normalizedPath}`;
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const data = (await response.json()) as {
        error?: string;
        message?: string;
      };
      return data.error || data.message || `Request failed (${response.status})`;
    }
    const text = await response.text();
    return text.slice(0, 240) || `Request failed (${response.status})`;
  } catch {
    return `Request failed (${response.status})`;
  }
}

async function jsonRequest<T>(
  path: string,
  init?: RequestInit,
  baseUrl = "",
): Promise<T> {
  const url = buildApiUrl(path, baseUrl);
  const response = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) {
    const message = await parseErrorMessage(response);
    throw new ApiError(message, response.status);
  }
  return (await response.json()) as T;
}

export async function fetchHealth(baseUrl = ""): Promise<HealthResponse> {
  return jsonRequest<HealthResponse>("/api/health", { method: "GET" }, baseUrl);
}

export async function fetchSamples(baseUrl = ""): Promise<SamplesResponse> {
  return jsonRequest<SamplesResponse>("/api/samples", { method: "GET" }, baseUrl);
}

export async function extractUrl(
  url: string,
  baseUrl = "",
): Promise<ExtractUrlResponse> {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new ApiError("Please enter a valid http:// or https:// URL.", 400);
  }
  return jsonRequest<ExtractUrlResponse>(
    "/api/extract-url",
    {
      method: "POST",
      body: JSON.stringify({ url: trimmed }),
    },
    baseUrl,
  );
}

export async function indexPage(
  page: PageContext,
  baseUrl = "",
): Promise<IndexPageResponse> {
  return jsonRequest<IndexPageResponse>(
    "/api/page/index",
    {
      method: "POST",
      body: JSON.stringify({ page }),
    },
    baseUrl,
  );
}

export async function sendChat(
  payload: ChatRequest,
  baseUrl = "",
): Promise<ChatResponse> {
  const body = sanitizeChatPayload(payload);
  return jsonRequest<ChatResponse>(
    "/api/chat",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
    baseUrl,
  );
}

export async function sendVoiceCommand(
  transcript: string,
  page?: PageContext,
  baseUrl = "",
): Promise<VoiceCommandResponse> {
  return jsonRequest<VoiceCommandResponse>(
    "/api/voice/command",
    {
      method: "POST",
      body: JSON.stringify({ transcript, page }),
    },
    baseUrl,
  );
}

export function sanitizeChatPayload(payload: ChatRequest): ChatRequest {
  const body: ChatRequest = {
    message: payload.message,
  };
  if (payload.sessionId) body.sessionId = payload.sessionId;
  if (payload.page) body.page = payload.page;
  if (payload.history && payload.history.length > 0) {
    body.history = payload.history.slice(-12);
  }
  if (payload.voiceMode !== undefined) body.voiceMode = payload.voiceMode;
  if (payload.provider && payload.provider !== "auto") {
    body.provider = payload.provider;
  }
  if (payload.apiKey?.trim()) {
    body.apiKey = payload.apiKey.trim();
  }
  return body;
}

export interface StreamCallbacks {
  onToken?: (text: string) => void;
  onCitations?: (citations: Citation[]) => void;
  onActions?: (actions: PageAction[]) => void;
  onDone?: (meta: {
    sessionId?: string;
    reply?: string;
    citations?: Citation[];
    actions?: PageAction[];
    suggestions?: string[];
    provider?: ResolvedProvider;
    latencyMs?: number;
  }) => void;
  onError?: (message: string) => void;
}

export function parseSseBlock(
  block: string,
): { event: string; data: unknown } | null {
  const lines = block.split(/\r?\n/);
  let event = "message";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return null;
  const raw = dataLines.join("\n");
  try {
    return { event, data: JSON.parse(raw) };
  } catch {
    return { event, data: raw };
  }
}

export async function streamChat(
  payload: ChatRequest,
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
  baseUrl = "",
): Promise<void> {
  const url = buildApiUrl("/api/chat/stream", baseUrl);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(sanitizeChatPayload(payload)),
    signal,
  });

  if (!response.ok) {
    const message = await parseErrorMessage(response);
    throw new ApiError(message, response.status);
  }

  if (!response.body) {
    throw new ApiError("Streaming response body unavailable.", 502);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const handleParsed = (event: string, data: unknown) => {
    const obj = (typeof data === "object" && data !== null ? data : {}) as Record<
      string,
      unknown
    >;

    if (event === "token") {
      const text =
        typeof data === "string"
          ? data
          : typeof obj.text === "string"
            ? obj.text
            : "";
      if (text) callbacks.onToken?.(text);
    } else if (event === "citations") {
      const citations = Array.isArray(data)
        ? (data as Citation[])
        : Array.isArray(obj.citations)
          ? (obj.citations as Citation[])
          : [];
      callbacks.onCitations?.(citations);
    } else if (event === "actions") {
      const actions = Array.isArray(data)
        ? (data as PageAction[])
        : Array.isArray(obj.actions)
          ? (obj.actions as PageAction[])
          : [];
      callbacks.onActions?.(actions);
    } else if (event === "done") {
      callbacks.onDone?.({
        sessionId:
          typeof obj.sessionId === "string" ? obj.sessionId : undefined,
        reply: typeof obj.reply === "string" ? obj.reply : undefined,
        citations: Array.isArray(obj.citations)
          ? (obj.citations as Citation[])
          : undefined,
        actions: Array.isArray(obj.actions)
          ? (obj.actions as PageAction[])
          : undefined,
        suggestions: Array.isArray(obj.suggestions)
          ? (obj.suggestions as string[])
          : undefined,
        provider:
          typeof obj.provider === "string" ? obj.provider : undefined,
        latencyMs:
          typeof obj.latencyMs === "number" ? obj.latencyMs : undefined,
      });
    } else if (event === "error") {
      const message =
        typeof data === "string"
          ? data
          : typeof obj.message === "string"
            ? obj.message
            : typeof obj.error === "string"
              ? obj.error
              : "Streaming error occurred.";
      callbacks.onError?.(message);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const parsed = parseSseBlock(part);
      if (parsed) handleParsed(parsed.event, parsed.data);
    }
  }

  if (buffer.trim()) {
    const parsed = parseSseBlock(buffer);
    if (parsed) handleParsed(parsed.event, parsed.data);
  }
}

export interface VoiceWsHandlers {
  onOpen?: () => void;
  onClose?: () => void;
  onError?: (message: string) => void;
  onMessage?: (message: WsServerMessage) => void;
}

export type WsConnectionState = "closed" | "connecting" | "open" | "ready";

/**
 * Lightweight managed WebSocket client for /ws/voice with init replay, ping keepalive,
 * and clean state tracking so the UI can fall back to SSE/REST whenever disconnected.
 */
export class VoiceWebSocketClient {
  private ws: WebSocket | null = null;
  private url: string;
  private handlers: VoiceWsHandlers;
  private state: WsConnectionState = "closed";
  private lastInit: {
    page?: PageContext;
    sessionId?: string;
    provider?: AIProvider;
    apiKey?: string;
  } | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private manualClose = false;
  private reconnectAttempts = 0;

  constructor(handlers: VoiceWsHandlers, url = buildWsUrl("/ws/voice")) {
    this.handlers = handlers;
    this.url = url;
  }

  getState(): WsConnectionState {
    return this.state;
  }

  isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect(): void {
    if (typeof WebSocket === "undefined") {
      this.state = "closed";
      this.handlers.onError?.("WebSocket is unavailable in this environment.");
      return;
    }
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.manualClose = false;
    this.state = "connecting";

    try {
      const socket = new WebSocket(this.url);
      this.ws = socket;

      socket.onopen = () => {
        this.state = "open";
        this.reconnectAttempts = 0;
        this.handlers.onOpen?.();
        if (this.lastInit) {
          this.sendInit(this.lastInit);
        }
        this.startHeartbeat();
      };

      socket.onmessage = (event: MessageEvent) => {
        try {
          const parsed = JSON.parse(String(event.data)) as WsServerMessage;
          if (parsed.type === "ready") {
            this.state = "ready";
          }
          this.handlers.onMessage?.(parsed);
        } catch {
          this.handlers.onError?.("Received malformed WebSocket message.");
        }
      };

      socket.onerror = () => {
        this.handlers.onError?.("Voice WebSocket connection interrupted.");
      };

      socket.onclose = () => {
        this.stopHeartbeat();
        this.ws = null;
        this.state = "closed";
        this.handlers.onClose?.();
        if (!this.manualClose && this.reconnectAttempts < 3) {
          this.reconnectAttempts += 1;
          const delay = Math.min(1500 * this.reconnectAttempts, 5000);
          this.reconnectTimer = setTimeout(() => {
            this.connect();
          }, delay);
        }
      };
    } catch {
      this.state = "closed";
      this.handlers.onError?.("Could not establish WebSocket connection.");
    }
  }

  send(message: WsClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(message));
    return true;
  }

  sendInit(params: {
    page?: PageContext;
    sessionId?: string;
    provider?: AIProvider;
    apiKey?: string;
  }): boolean {
    this.lastInit = { ...params };
    const message: WsClientMessage = {
      type: "init",
      page: params.page,
      sessionId: params.sessionId,
      provider: params.provider && params.provider !== "auto" ? params.provider : undefined,
      apiKey: params.apiKey?.trim() || undefined,
    };
    return this.send(message);
  }

  sendTranscript(text: string, final = true): boolean {
    return this.send({ type: "transcript", text, final });
  }

  sendInterrupt(): boolean {
    return this.send({ type: "interrupt" });
  }

  sendPing(): boolean {
    return this.send({ type: "ping" });
  }

  disconnect(): void {
    this.manualClose = true;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors during teardown
      }
      this.ws = null;
    }
    this.state = "closed";
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (this.isOpen()) {
        this.sendPing();
      }
    }, 25000);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
