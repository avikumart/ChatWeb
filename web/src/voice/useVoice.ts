import { useCallback, useEffect, useRef, useState } from "react";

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
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export interface UseVoiceOptions {
  continuous: boolean;
  ttsVoice: string;
  ttsRate: number;
  onInterimTranscript?: (text: string) => void;
  onFinalTranscript?: (text: string) => void;
  onBargeIn?: () => void;
}

export interface VoiceHookState {
  sttSupported: boolean;
  ttsSupported: boolean;
  isListening: boolean;
  isSpeaking: boolean;
  micDenied: boolean;
  liveTranscript: string;
  audioLevel: number;
  voices: SpeechSynthesisVoice[];
  errorMessage: string | null;
  startListening: () => void;
  stopListening: () => void;
  toggleListening: () => void;
  speak: (text: string, onEnd?: () => void) => void;
  stopSpeaking: () => void;
  clearError: () => void;
}

export function stripForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " code block omitted ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#>*_~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function useVoice({
  continuous,
  ttsVoice,
  ttsRate,
  onInterimTranscript,
  onFinalTranscript,
  onBargeIn,
}: UseVoiceOptions): VoiceHookState {
  const [sttSupported] = useState(() => Boolean(getSpeechRecognitionCtor()));
  const [ttsSupported] = useState(
    () => typeof window !== "undefined" && "speechSynthesis" in window,
  );
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [micDenied, setMicDenied] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [audioLevel, setAudioLevel] = useState(0);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const keepListeningRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const onFinalRef = useRef(onFinalTranscript);
  const onInterimRef = useRef(onInterimTranscript);
  const onBargeInRef = useRef(onBargeIn);
  const continuousRef = useRef(continuous);

  onFinalRef.current = onFinalTranscript;
  onInterimRef.current = onInterimTranscript;
  onBargeInRef.current = onBargeIn;
  continuousRef.current = continuous;

  // Load available TTS voices
  useEffect(() => {
    if (!ttsSupported) return;
    const synth = window.speechSynthesis;
    const loadVoices = () => {
      const list = synth.getVoices();
      if (list.length > 0) setVoices(list);
    };
    loadVoices();
    synth.onvoiceschanged = loadVoices;
    return () => {
      synth.onvoiceschanged = null;
    };
  }, [ttsSupported]);

  const stopAudioAnalyser = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const startAudioAnalyser = useCallback(async () => {
    stopAudioAnalyser();
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof AudioContext === "undefined"
    ) {
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        if (!audioCtxRef.current) return;
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i += 1) {
          sum += data[i];
        }
        const avg = sum / data.length / 255;
        setAudioLevel(Math.min(1, avg * 2.2));
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // Gracefully fall back to synthetic waveform animation without blocking STT
      setAudioLevel(0);
    }
  }, [stopAudioAnalyser]);

  const stopSpeaking = useCallback(() => {
    if (!ttsSupported) return;
    window.speechSynthesis.cancel();
    setIsSpeaking(false);
    onBargeInRef.current?.();
  }, [ttsSupported]);

  const speak = useCallback(
    (text: string, onEnd?: () => void) => {
      if (!ttsSupported) return;
      const clean = stripForSpeech(text);
      if (!clean) return;

      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.rate = Math.min(2, Math.max(0.6, ttsRate));
      if (ttsVoice) {
        const match = window.speechSynthesis
          .getVoices()
          .find((v) => v.name === ttsVoice || v.voiceURI === ttsVoice);
        if (match) utterance.voice = match;
      }

      utterance.onstart = () => setIsSpeaking(true);
      utterance.onend = () => {
        setIsSpeaking(false);
        onEnd?.();
      };
      utterance.onerror = () => {
        setIsSpeaking(false);
        onEnd?.();
      };

      window.speechSynthesis.speak(utterance);
    },
    [ttsSupported, ttsRate, ttsVoice],
  );

  const stopListening = useCallback(() => {
    keepListeningRef.current = false;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore already-stopped errors
      }
      recognitionRef.current = null;
    }
    setIsListening(false);
    setLiveTranscript("");
    stopAudioAnalyser();
  }, [stopAudioAnalyser]);

  const startListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setErrorMessage(
        "Voice recognition isn't supported in this browser. Type below or try Chrome, Edge, or Safari.",
      );
      return;
    }

    // Barge in if currently speaking
    if (ttsSupported && window.speechSynthesis.speaking) {
      window.speechSynthesis.cancel();
      setIsSpeaking(false);
      onBargeInRef.current?.();
    }

    setErrorMessage(null);
    setMicDenied(false);
    keepListeningRef.current = continuousRef.current;

    const recognition = new Ctor();
    recognition.continuous = continuousRef.current;
    recognition.interimResults = true;
    recognition.lang = "en-US";

    recognition.onstart = () => {
      setIsListening(true);
      void startAudioAnalyser();
    };

    recognition.onresult = (event) => {
      let interim = "";
      let finalChunk = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const transcript = res[0]?.transcript ?? "";
        if (res.isFinal) {
          finalChunk += transcript;
        } else {
          interim += transcript;
        }
      }

      if (interim.trim()) {
        setLiveTranscript(interim.trim());
        onInterimRef.current?.(interim.trim());
      }

      if (finalChunk.trim()) {
        const cleaned = finalChunk.trim();
        setLiveTranscript("");
        onFinalRef.current?.(cleaned);
        if (!continuousRef.current) {
          stopListening();
        }
      }
    };

    recognition.onerror = (event) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        setMicDenied(true);
        setErrorMessage(
          "Microphone access was blocked. Allow microphone permission or type your question below.",
        );
        keepListeningRef.current = false;
      } else if (event.error === "no-speech") {
        // Gentle silence — don't spam errors
      } else if (event.error !== "aborted") {
        setErrorMessage(`Voice input paused (${event.error}).`);
      }
      setIsListening(false);
      stopAudioAnalyser();
    };

    recognition.onend = () => {
      if (keepListeningRef.current && continuousRef.current) {
        try {
          recognition.start();
          return;
        } catch {
          // Fall through to cleanup
        }
      }
      setIsListening(false);
      setLiveTranscript("");
      stopAudioAnalyser();
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      setErrorMessage("Could not start microphone listening.");
      setIsListening(false);
    }
  }, [startAudioAnalyser, stopAudioAnalyser, stopListening, ttsSupported]);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  }, [isListening, startListening, stopListening]);

  const clearError = useCallback(() => setErrorMessage(null), []);

  useEffect(() => {
    return () => {
      keepListeningRef.current = false;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // noop
        }
      }
      stopAudioAnalyser();
      if (ttsSupported) {
        window.speechSynthesis.cancel();
      }
    };
  }, [stopAudioAnalyser, ttsSupported]);

  return {
    sttSupported,
    ttsSupported,
    isListening,
    isSpeaking,
    micDenied,
    liveTranscript,
    audioLevel,
    voices,
    errorMessage,
    startListening,
    stopListening,
    toggleListening,
    speak,
    stopSpeaking,
    clearError,
  };
}
