export interface SpeechCallbacks {
  onTranscript?: (text: string, isFinal: boolean) => void;
  onListeningChange?: (listening: boolean) => void;
  onSpeakingChange?: (speaking: boolean) => void;
  onError?: (error: string) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

/**
 * Clean wrapper around Web Speech API STT (SpeechRecognition) and TTS (speechSynthesis)
 * with graceful fallback, barge-in cancellation, continuous & push-to-talk modes.
 */
export class SpeechController {
  private recognition: SpeechRecognitionLike | null = null;
  private listening = false;
  private speaking = false;
  private continuous = false;
  private shouldRestart = false;
  private voiceName = '';
  private speechRate = 1.0;
  private callbacks: SpeechCallbacks;

  constructor(callbacks: SpeechCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public isSttSupported(): boolean {
    return getRecognitionCtor() !== null;
  }

  public isTtsSupported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  public isListening(): boolean {
    return this.listening;
  }

  public isSpeaking(): boolean {
    return this.speaking;
  }

  public setVoiceOptions(voiceName: string, speechRate: number): void {
    this.voiceName = voiceName;
    this.speechRate = Math.min(2.0, Math.max(0.5, Number.isFinite(speechRate) ? speechRate : 1.0));
  }

  public getVoices(): SpeechSynthesisVoice[] {
    if (!this.isTtsSupported()) return [];
    try {
      return window.speechSynthesis.getVoices();
    } catch {
      return [];
    }
  }

  public startListening(options: { continuous?: boolean; lang?: string } = {}): boolean {
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      this.callbacks.onError?.(
        'Voice recognition is not supported in this browser. You can still type your question below.'
      );
      return false;
    }

    // Barge-in: stop TTS immediately when the user starts speaking
    this.stopSpeaking();

    this.continuous = Boolean(options.continuous);
    this.shouldRestart = this.continuous;

    if (this.recognition) {
      try {
        this.recognition.abort();
      } catch {
        // ignore
      }
      this.recognition = null;
    }

    const rec = new Ctor();
    rec.continuous = this.continuous;
    rec.interimResults = true;
    rec.lang = options.lang || (typeof navigator !== 'undefined' ? navigator.language : 'en-US');

    rec.onstart = () => {
      this.listening = true;
      this.callbacks.onListeningChange?.(true);
    };

    rec.onresult = (event) => {
      let interim = '';
      let finalChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = res[0]?.transcript || '';
        if (res.isFinal) {
          finalChunk += text;
        } else {
          interim += text;
        }
      }
      if (finalChunk.trim()) {
        this.callbacks.onTranscript?.(finalChunk.trim(), true);
      } else if (interim.trim()) {
        this.callbacks.onTranscript?.(interim.trim(), false);
      }
    };

    rec.onerror = (ev) => {
      const code = ev.error;
      if (code === 'aborted' || code === 'no-speech') return;
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this.shouldRestart = false;
        this.callbacks.onError?.(
          'Microphone permission denied. Allow mic access in browser settings or use text chat.'
        );
        return;
      }
      this.callbacks.onError?.(`Speech recognition error: ${code}`);
    };

    rec.onend = () => {
      this.listening = false;
      this.callbacks.onListeningChange?.(false);
      if (this.shouldRestart && this.continuous) {
        setTimeout(() => {
          if (this.shouldRestart && !this.listening) {
            try {
              rec.start();
            } catch {
              this.shouldRestart = false;
            }
          }
        }, 200);
      }
    };

    this.recognition = rec;
    try {
      rec.start();
      return true;
    } catch (err) {
      this.listening = false;
      this.shouldRestart = false;
      this.callbacks.onError?.(
        err instanceof Error ? err.message : 'Unable to start microphone.'
      );
      return false;
    }
  }

  public stopListening(): void {
    this.shouldRestart = false;
    this.continuous = false;
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // ignore
      }
    }
    if (this.listening) {
      this.listening = false;
      this.callbacks.onListeningChange?.(false);
    }
  }

  public speak(text: string): boolean {
    if (!this.isTtsSupported()) return false;
    const cleaned = text
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_`#>]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) return false;

    this.stopSpeaking();

    try {
      const utterance = new SpeechSynthesisUtterance(cleaned.slice(0, 2500));
      utterance.rate = this.speechRate;
      if (this.voiceName) {
        const match = this.getVoices().find((v) => v.name === this.voiceName);
        if (match) utterance.voice = match;
      }
      utterance.onstart = () => {
        this.speaking = true;
        this.callbacks.onSpeakingChange?.(true);
      };
      utterance.onend = () => {
        this.speaking = false;
        this.callbacks.onSpeakingChange?.(false);
      };
      utterance.onerror = () => {
        this.speaking = false;
        this.callbacks.onSpeakingChange?.(false);
      };
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      this.speaking = false;
      this.callbacks.onSpeakingChange?.(false);
      return false;
    }
  }

  public stopSpeaking(): void {
    if (this.isTtsSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    if (this.speaking) {
      this.speaking = false;
      this.callbacks.onSpeakingChange?.(false);
    }
  }

  public dispose(): void {
    this.stopListening();
    this.stopSpeaking();
    this.recognition = null;
  }
}
