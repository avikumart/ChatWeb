export interface PageChunk {
  id: string;
  heading?: string;
  level?: number;
  text: string;
  selector: string;
  index: number;
  wordCount: number;
}

export type PageElementType =
  | 'heading'
  | 'link'
  | 'button'
  | 'input'
  | 'section'
  | 'text';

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

export interface PageContext {
  url: string;
  title: string;
  description?: string;
  language?: string;
  text: string;
  fetchedAt: string;
  chunks: PageChunk[];
  elements: PageElement[];
  metadata?: Record<string, string>;
}

export interface Citation {
  id?: string;
  chunkId: string;
  quote: string;
  heading?: string;
  selector?: string;
  score?: number;
}

export type PageActionType =
  | 'scroll'
  | 'highlight'
  | 'click'
  | 'focus'
  | 'input'
  | 'read_aloud'
  | 'summarize'
  | 'clear_highlights'
  | 'navigate'
  | 'open_settings'
  | (string & {});

export interface PageAction {
  type: PageActionType;
  targetSelector?: string;
  targetText?: string;
  label?: string;
  value?: string;
  direction?: 'up' | 'down' | 'top' | 'bottom' | string;
  url?: string;
  requiresConfirm?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  citations?: Citation[];
  actions?: PageAction[];
  voiceMode?: boolean;
  timestamp: string;
  provider?: string;
  latencyMs?: number;
  streaming?: boolean;
  error?: boolean;
}

export type AiProvider = 'auto' | 'gemini' | 'openai' | 'local';
export type ThemeMode = 'dark' | 'light' | 'system';

export interface ExtensionSettings {
  backendUrl: string;
  provider: AiProvider;
  apiKey: string;
  voiceName: string;
  speechRate: number;
  autoSpeak: boolean;
  continuousMode: boolean;
  theme: ThemeMode;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  backendUrl: 'http://localhost:8080',
  provider: 'auto',
  apiKey: '',
  voiceName: '',
  speechRate: 1.0,
  autoSpeak: true,
  continuousMode: false,
  theme: 'dark',
};

export interface HealthResponse {
  status: string;
  version: string;
  aiProvider: string;
  uptimeSec: number;
  features: {
    voiceWs: boolean;
    urlFetch: boolean;
    extensionDownload: boolean;
  };
}

export interface IndexPageResponse {
  sessionId: string;
  chunkCount: number;
  summary: string;
  suggestions: string[];
}

export interface ChatResponse {
  sessionId: string;
  reply: string;
  citations: Citation[];
  actions: PageAction[];
  suggestions: string[];
  provider: string;
  latencyMs: number;
}

export interface VoiceCommandResponse {
  isCommand: boolean;
  intent: string;
  actions: PageAction[];
  spokenReply: string;
}

export type VoiceHudState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';

export type WsClientMessage =
  | {
      type: 'init';
      page?: PageContext;
      sessionId?: string;
      provider?: AiProvider;
      apiKey?: string;
    }
  | { type: 'transcript'; text: string; final: boolean }
  | { type: 'interrupt' }
  | { type: 'ping' };

export type WsServerMessage =
  | { type: 'ready'; sessionId: string; aiProvider: string }
  | { type: 'status'; state: string }
  | { type: 'token'; text: string }
  | {
      type: 'result';
      reply: string;
      citations: Citation[];
      actions: PageAction[];
      spokenReply: string;
      provider: string;
      latencyMs: number;
    }
  | { type: 'interrupted' }
  | { type: 'pong' }
  | { type: 'error'; message: string };

export type ExtensionMessage =
  | { type: 'EXTRACT_PAGE' }
  | { type: 'EXECUTE_ACTION'; action: PageAction }
  | { type: 'CLEAR_HIGHLIGHTS' }
  | { type: 'TOGGLE_VOICE_HUD'; visible?: boolean }
  | { type: 'UPDATE_VOICE_HUD'; state: VoiceHudState; transcript?: string; muted?: boolean }
  | { type: 'GET_SELECTION' }
  | { type: 'VOICE_HUD_EVENT'; event: 'stop' | 'toggle_mute' | 'toggle_listen' | 'close' }
  | { type: 'OPEN_SIDEPANEL_WITH_PROMPT'; prompt: string; source?: string }
  | { type: 'GET_PENDING_PROMPT' }
  | { type: 'GET_SETTINGS' }
  | { type: 'SAVE_SETTINGS'; settings: Partial<ExtensionSettings> };

export interface ActionExecutionResult {
  ok: boolean;
  action: PageActionType;
  message: string;
  pendingConfirm?: boolean;
  selector?: string;
}
