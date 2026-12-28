export type PageElementType =
  | "heading"
  | "link"
  | "button"
  | "input"
  | "section"
  | "text";

export interface PageElement {
  id: string;
  type: PageElementType;
  label: string;
  selector: string;
  tagName?: string;
  href?: string;
  inputType?: string;
  level?: number;
}

export interface PageChunk {
  id: string;
  heading?: string;
  level?: number;
  text: string;
  selector: string;
  index: number;
  wordCount: number;
  elementIds?: string[];
}

export interface PageContext {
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

export interface Citation {
  id: string;
  chunkId: string;
  quote: string;
  selector: string;
  heading?: string;
  score: number;
}

export type PageActionType =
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

export interface PageAction {
  type: PageActionType;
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

export type ChatRole = "user" | "assistant" | "system";

export type AIProviderName = "gemini" | "openai" | "local";
export type RequestedProvider = "auto" | AIProviderName;

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  timestamp: string;
  citations?: Citation[];
  actions?: PageAction[];
  voiceMode?: boolean;
  provider?: AIProviderName;
}

export interface SamplePage {
  id: string;
  category: string;
  title: string;
  description: string;
  url: string;
  icon: string;
  suggestedPrompts: string[];
  page: PageContext;
}

export interface SessionRecord {
  sessionId: string;
  page?: PageContext;
  pageTitle: string;
  pageUrl: string;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface VoiceCommandResult {
  isCommand: boolean;
  intent: string;
  actions: PageAction[];
  spokenReply: string;
  confidence: number;
}

export interface ChatResponse {
  sessionId: string;
  reply: string;
  citations: Citation[];
  actions: PageAction[];
  suggestions: string[];
  provider: AIProviderName;
  latencyMs: number;
}

export interface HealthResponse {
  status: "ok";
  version: string;
  aiProvider: AIProviderName;
  uptimeSec: number;
  features: {
    voiceWs: boolean;
    urlFetch: boolean;
    extensionDownload: boolean;
  };
}
