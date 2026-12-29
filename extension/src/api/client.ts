import type {
  AiProvider,
  ChatMessage,
  ChatResponse,
  Citation,
  ExtensionSettings,
  HealthResponse,
  IndexPageResponse,
  PageAction,
  PageContext,
  VoiceCommandResponse,
  WsClientMessage,
  WsServerMessage,
} from '../types';

export class ApiError extends Error {
  public readonly status?: number;
  public readonly offline: boolean;

  constructor(message: string, options: { status?: number; offline?: boolean } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status;
    this.offline = Boolean(options.offline);
  }
}

export interface ChatRequestOptions {
  sessionId?: string;
  message: string;
  page?: PageContext;
  history?: Array<Pick<ChatMessage, 'role' | 'content'>>;
  voiceMode?: boolean;
  provider?: AiProvider;
  apiKey?: string;
  signal?: AbortSignal;
}

export interface StreamHandlers {
  onToken?: (token: string) => void;
  onCitations?: (citations: Citation[]) => void;
  onActions?: (actions: PageAction[]) => void;
  onDone?: (payload: {
    sessionId?: string;
    reply?: string;
    provider?: string;
    latencyMs?: number;
    suggestions?: string[];
  }) => void;
  onError?: (message: string) => void;
}

function cleanBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function buildWsUrl(backendUrl: string): string {
  const base = cleanBaseUrl(backendUrl);
  if (base.startsWith('https://')) {
    return `wss://${base.slice('https://'.length)}/ws/voice`;
  }
  if (base.startsWith('http://')) {
    return `ws://${base.slice('http://'.length)}/ws/voice`;
  }
  return `ws://${base}/ws/voice`;
}

export function buildHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey && apiKey.trim()) {
    headers['X-API-Key'] = apiKey.trim();
  }
  return headers;
}

export class ChatWebApiClient {
  private baseUrl: string;
  private defaultProvider: AiProvider;
  private defaultApiKey: string;

  constructor(settings: Pick<ExtensionSettings, 'backendUrl' | 'provider' | 'apiKey'>) {
    this.baseUrl = cleanBaseUrl(settings.backendUrl);
    this.defaultProvider = settings.provider;
    this.defaultApiKey = settings.apiKey;
  }

  public updateSettings(
    settings: Pick<ExtensionSettings, 'backendUrl' | 'provider' | 'apiKey'>
  ): void {
    this.baseUrl = cleanBaseUrl(settings.backendUrl);
    this.defaultProvider = settings.provider;
    this.defaultApiKey = settings.apiKey;
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
    apiKey?: string
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          ...buildHeaders(apiKey ?? this.defaultApiKey),
          ...(init.headers as Record<string, string> | undefined),
        },
      });
    } catch {
      throw new ApiError(
        `Cannot reach ChatWeb backend at ${this.baseUrl}. Check that the server is running or update Backend URL in Settings.`,
        { offline: true }
      );
    }

    if (!response.ok) {
      let errMsg = `Backend request failed (${response.status})`;
      try {
        const body = (await response.json()) as { error?: string; message?: string };
        errMsg = body.error || body.message || errMsg;
      } catch {
        // Use generic status message
      }
      throw new ApiError(errMsg, { status: response.status });
    }

    return (await response.json()) as T;
  }

  public async health(signal?: AbortSignal): Promise<HealthResponse> {
    return this.requestJson<HealthResponse>('/api/health', {
      method: 'GET',
      signal,
    });
  }

  public async indexPage(page: PageContext): Promise<IndexPageResponse> {
    return this.requestJson<IndexPageResponse>('/api/page/index', {
      method: 'POST',
      body: JSON.stringify({ page }),
    });
  }

  public async chat(options: ChatRequestOptions): Promise<ChatResponse> {
    const provider = options.provider ?? this.defaultProvider;
    const apiKey = (options.apiKey ?? this.defaultApiKey).trim();
    const payload: Record<string, unknown> = {
      message: options.message,
      voiceMode: Boolean(options.voiceMode),
      provider,
    };
    if (options.sessionId) payload.sessionId = options.sessionId;
    if (options.page) payload.page = options.page;
    if (options.history) payload.history = options.history;
    if (apiKey) payload.apiKey = apiKey;

    return this.requestJson<ChatResponse>(
      '/api/chat',
      {
        method: 'POST',
        body: JSON.stringify(payload),
        signal: options.signal,
      },
      apiKey
    );
  }

  public async voiceCommand(
    transcript: string,
    page?: PageContext
  ): Promise<VoiceCommandResponse> {
    return this.requestJson<VoiceCommandResponse>('/api/voice/command', {
      method: 'POST',
      body: JSON.stringify({ transcript, page }),
    });
  }

  public async chatStream(
    options: ChatRequestOptions,
    handlers: StreamHandlers
  ): Promise<void> {
    const provider = options.provider ?? this.defaultProvider;
    const apiKey = (options.apiKey ?? this.defaultApiKey).trim();
    const payload: Record<string, unknown> = {
      message: options.message,
      voiceMode: Boolean(options.voiceMode),
      provider,
    };
    if (options.sessionId) payload.sessionId = options.sessionId;
    if (options.page) payload.page = options.page;
    if (options.history) payload.history = options.history;
    if (apiKey) payload.apiKey = apiKey;

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/chat/stream`, {
        method: 'POST',
        headers: buildHeaders(apiKey),
        body: JSON.stringify(payload),
        signal: options.signal,
      });
    } catch {
      throw new ApiError(
        `Cannot reach ChatWeb backend at ${this.baseUrl}. Check that the server is running.`,
        { offline: true }
      );
    }

    if (!response.ok || !response.body) {
      throw new ApiError(`Streaming chat failed (${response.status}).`, {
        status: response.status,
      });
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const processEventBlock = (block: string) => {
      const lines = block.split(/\r?\n/);
      let eventType = 'message';
      const dataLines: string[] = [];

      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventType = line.slice('event:'.length).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice('data:'.length).trim());
        }
      }

      if (dataLines.length === 0) return;
      const rawData = dataLines.join('\n');
      let parsed: Record<string, unknown> | string = rawData;
      try {
        parsed = JSON.parse(rawData) as Record<string, unknown>;
      } catch {
        // plain string data
      }

      if (eventType === 'token') {
        const text =
          typeof parsed === 'string'
            ? parsed
            : typeof parsed.text === 'string'
              ? parsed.text
              : typeof parsed.token === 'string'
                ? parsed.token
                : '';
        if (text) handlers.onToken?.(text);
      } else if (eventType === 'citations') {
        const list = Array.isArray(parsed)
          ? (parsed as Citation[])
          : typeof parsed === 'object' && Array.isArray(parsed.citations)
            ? (parsed.citations as Citation[])
            : [];
        handlers.onCitations?.(list);
      } else if (eventType === 'actions') {
        const list = Array.isArray(parsed)
          ? (parsed as PageAction[])
          : typeof parsed === 'object' && Array.isArray(parsed.actions)
            ? (parsed.actions as PageAction[])
            : [];
        handlers.onActions?.(list);
      } else if (eventType === 'done') {
        handlers.onDone?.(
          typeof parsed === 'object' && parsed !== null
            ? {
                sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined,
                reply: typeof parsed.reply === 'string' ? parsed.reply : undefined,
                provider: typeof parsed.provider === 'string' ? parsed.provider : undefined,
                latencyMs: typeof parsed.latencyMs === 'number' ? parsed.latencyMs : undefined,
                suggestions: Array.isArray(parsed.suggestions)
                  ? (parsed.suggestions as string[])
                  : undefined,
              }
            : {}
        );
      } else if (eventType === 'error') {
        const msg =
          typeof parsed === 'string'
            ? parsed
            : typeof parsed.message === 'string'
              ? parsed.message
              : typeof parsed.error === 'string'
                ? parsed.error
                : 'Streaming error';
        handlers.onError?.(msg);
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() || '';
        for (const part of parts) {
          if (part.trim()) processEventBlock(part);
        }
      }
      if (buffer.trim()) {
        processEventBlock(buffer);
      }
    } finally {
      reader.releaseLock();
    }
  }

  public createVoiceSocket(handlers: {
    onOpen?: () => void;
    onMessage?: (msg: WsServerMessage) => void;
    onClose?: () => void;
    onError?: (err: string) => void;
  }): VoiceSocketClient {
    return new VoiceSocketClient(buildWsUrl(this.baseUrl), handlers);
  }
}

export class VoiceSocketClient {
  private ws: WebSocket | null = null;
  private url: string;
  private handlers: {
    onOpen?: () => void;
    onMessage?: (msg: WsServerMessage) => void;
    onClose?: () => void;
    onError?: (err: string) => void;
  };
  private lastInit: Extract<WsClientMessage, { type: 'init' }> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private manualClose = false;
  private reconnectAttempts = 0;

  constructor(
    url: string,
    handlers: {
      onOpen?: () => void;
      onMessage?: (msg: WsServerMessage) => void;
      onClose?: () => void;
      onError?: (err: string) => void;
    }
  ) {
    this.url = url;
    this.handlers = handlers;
  }

  public connect(): void {
    if (typeof WebSocket === 'undefined') {
      this.handlers.onError?.('WebSocket not available in this environment.');
      return;
    }
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.manualClose = false;
    try {
      const ws = new WebSocket(this.url);
      ws.onopen = () => {
        this.reconnectAttempts = 0;
        this.handlers.onOpen?.();
        if (this.lastInit) {
          this.send(this.lastInit);
        }
        this.pingTimer = setInterval(() => {
          if (this.isOpen()) {
            this.send({ type: 'ping' });
          }
        }, 25000);
      };
      ws.onmessage = (event) => {
        try {
          const parsed = JSON.parse(String(event.data)) as WsServerMessage;
          this.handlers.onMessage?.(parsed);
        } catch {
          // ignore malformed frame
        }
      };
      ws.onerror = () => this.handlers.onError?.('Voice WebSocket connection failed.');
      ws.onclose = () => {
        this.clearTimers();
        this.ws = null;
        this.handlers.onClose?.();
        if (!this.manualClose && this.reconnectAttempts < 3) {
          this.reconnectAttempts += 1;
          const delay = Math.min(1000 * 2 ** (this.reconnectAttempts - 1), 5000);
          this.reconnectTimer = setTimeout(() => {
            this.connect();
          }, delay);
        }
      };
      this.ws = ws;
    } catch {
      this.handlers.onError?.('Failed to initialize Voice WebSocket.');
    }
  }

  public isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public send(message: WsClientMessage): boolean {
    if (message.type === 'init') {
      this.lastInit = message;
    }
    if (!this.isOpen() || !this.ws) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  public close(): void {
    this.manualClose = true;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  private clearTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
