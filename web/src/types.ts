export type AIProvider = "auto" | "gemini" | "openai" | "local";
export type ResolvedProvider = "gemini" | "openai" | "local" | string;
export type ThemeMode = "dark" | "light";
export type ViewerMode = "samples" | "url" | "paste";
export type VoiceState =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "error";
export type TransportMode = "ws" | "sse" | "rest" | "connecting" | "offline";

export interface PageChunk {
  id: string;
  heading?: string;
  level?: number;
  text: string;
  selector?: string;
  tag?: string;
  order?: number;
  index?: number;
  wordCount?: number;
  elementIds?: string[];
}

export interface PageElement {
  id: string;
  tag?: string;
  tagName?: string;
  role?: string;
  label?: string;
  text?: string;
  href?: string;
  selector?: string;
  type?: "heading" | "link" | "button" | "input" | "section" | "text" | string;
  inputType?: string;
  level?: number;
}

export interface PageContext {
  url: string;
  title: string;
  description?: string;
  html?: string;
  contentHtml?: string;
  text?: string;
  chunks: PageChunk[];
  elements?: PageElement[];
  wordCount?: number;
  extractedAt?: string;
  fetchedAt?: string;
  language?: string;
  metadata?: Record<string, string>;
}

export interface SamplePage {
  id: string;
  title: string;
  category?: string;
  description?: string;
  url?: string;
  icon?: string;
  html?: string;
  suggestedPrompts?: string[];
  page: PageContext;
}

export interface Citation {
  id?: string;
  chunkId?: string;
  heading?: string;
  quote: string;
  selector?: string;
  score?: number;
  label?: string;
}

export type PageActionType =
  | "scroll"
  | "scroll_to"
  | "highlight"
  | "click"
  | "focus"
  | "read_aloud"
  | "summarize"
  | "clear_highlights"
  | "navigate"
  | "open_settings"
  | string;

export interface PageAction {
  type: PageActionType;
  label?: string;
  targetSelector?: string;
  selector?: string;
  targetText?: string;
  chunkId?: string;
  direction?: "up" | "down" | "top" | "bottom";
  url?: string;
  requiresConfirm?: boolean;
  confirmMessage?: string;
  description?: string;
  reason?: string;
  value?: string;
  amount?: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: number;
  citations?: Citation[];
  actions?: PageAction[];
  suggestions?: string[];
  provider?: ResolvedProvider;
  latencyMs?: number;
  voiceMode?: boolean;
  streaming?: boolean;
  error?: boolean;
}

export interface HealthResponse {
  status: string;
  version: string;
  aiProvider: ResolvedProvider;
  uptimeSec: number;
  features: {
    voiceWs: boolean;
    urlFetch: boolean;
    extensionDownload: boolean;
  };
}

export interface ExtractUrlResponse {
  page: PageContext;
  chunkCount: number;
}

export interface IndexPageResponse {
  sessionId: string;
  chunkCount: number;
  summary: string;
  suggestions: string[];
}

export interface ChatRequest {
  sessionId?: string;
  message: string;
  page?: PageContext;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  voiceMode?: boolean;
  apiKey?: string;
  provider?: AIProvider;
}

export interface ChatResponse {
  sessionId: string;
  reply: string;
  citations: Citation[];
  actions: PageAction[];
  suggestions: string[];
  provider: ResolvedProvider;
  latencyMs: number;
}

export interface VoiceCommandResponse {
  isCommand: boolean;
  intent?: string;
  actions: PageAction[];
  spokenReply?: string;
}

export interface SamplesResponse {
  samples: SamplePage[];
}

export interface AppSettings {
  provider: AIProvider;
  apiKey: string;
  autoSpeak: boolean;
  ttsVoice: string;
  ttsRate: number;
  theme: ThemeMode;
  continuousVoice: boolean;
}

export type WsClientMessage =
  | {
      type: "init";
      page?: PageContext;
      sessionId?: string;
      provider?: AIProvider;
      apiKey?: string;
    }
  | {
      type: "transcript";
      text: string;
      final: boolean;
    }
  | {
      type: "interrupt";
    }
  | {
      type: "ping";
    };

export type WsServerMessage =
  | { type: "ready"; sessionId: string; aiProvider: ResolvedProvider }
  | { type: "status"; state: VoiceState | string }
  | { type: "token"; text: string }
  | {
      type: "result";
      reply: string;
      citations?: Citation[];
      actions?: PageAction[];
      suggestions?: string[];
      spokenReply?: string;
      provider?: ResolvedProvider;
      latencyMs?: number;
    }
  | { type: "interrupted" }
  | { type: "pong" }
  | { type: "error"; message: string };
