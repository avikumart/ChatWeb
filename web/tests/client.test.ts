import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VoiceWebSocketClient,
  buildApiUrl,
  buildWsUrl,
  parseSseBlock,
  sanitizeChatPayload,
  streamChat,
} from "../src/api/client";

class MockWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }

  emitOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  emitMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

describe("API client helpers & VoiceWebSocket", () => {
  afterEach(() => {
    MockWebSocket.instances = [];
    vi.unstubAllGlobals();
  });

  it("builds REST and WebSocket URLs correctly", () => {
    expect(buildApiUrl("/api/health")).toBe("/api/health");
    expect(buildApiUrl("api/samples", "https://chatweb.run.app/")).toBe(
      "https://chatweb.run.app/api/samples",
    );
    expect(buildWsUrl("/ws/voice", "https://chatweb.run.app")).toBe(
      "wss://chatweb.run.app/ws/voice",
    );
    expect(buildWsUrl("/ws/voice", "http://localhost:8080/")).toBe(
      "ws://localhost:8080/ws/voice",
    );
  });

  it("omits empty apiKey and auto provider from chat payload", () => {
    const clean = sanitizeChatPayload({
      message: "Summarize",
      provider: "auto",
      apiKey: "   ",
      voiceMode: true,
    });
    expect(clean.provider).toBeUndefined();
    expect(clean.apiKey).toBeUndefined();
    expect(clean.voiceMode).toBe(true);

    const withKey = sanitizeChatPayload({
      message: "Hello",
      provider: "gemini",
      apiKey: "  test-key  ",
    });
    expect(withKey.provider).toBe("gemini");
    expect(withKey.apiKey).toBe("test-key");
  });

  it("parses SSE blocks and streams events cleanly", async () => {
    expect(parseSseBlock('event: token\ndata: {"text":"Hi "}')).toEqual({
      event: "token",
      data: { text: "Hi " },
    });

    const encoder = new TextEncoder();
    const ssePayload = [
      'event: token\ndata: {"text":"Hello "}\n\n',
      'event: token\ndata: {"text":"world"}\n\n',
      'event: citations\ndata: [{"quote":"Exact quote","chunkId":"c1"}]\n\n',
      'event: done\ndata: {"sessionId":"s1","provider":"local","latencyMs":12}\n\n',
    ].join("");

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
        controller.close();
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      ),
    );

    const tokens: string[] = [];
    const citations: unknown[] = [];
    let doneMeta: { sessionId?: string; provider?: string } = {};

    await streamChat(
      { message: "Test" },
      {
        onToken: (t) => tokens.push(t),
        onCitations: (c) => citations.push(...c),
        onDone: (m) => {
          doneMeta = m;
        },
      },
    );

    expect(tokens.join("")).toBe("Hello world");
    expect(citations).toHaveLength(1);
    expect(doneMeta.sessionId).toBe("s1");
    expect(doneMeta.provider).toBe("local");
  });

  it("tracks VoiceWebSocket state transitions and message serialization", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    const messages: unknown[] = [];
    const client = new VoiceWebSocketClient(
      {
        onMessage: (m) => messages.push(m),
      },
      "ws://localhost:8080/ws/voice",
    );

    expect(client.getState()).toBe("closed");
    client.connect();
    expect(client.getState()).toBe("connecting");

    const ws = MockWebSocket.instances[0];
    ws.emitOpen();
    expect(client.getState()).toBe("open");

    client.sendInit({ provider: "local" });
    ws.emitMessage({ type: "ready", sessionId: "sess-1", aiProvider: "local" });
    expect(client.getState()).toBe("ready");

    expect(client.sendTranscript("scroll to pricing", true)).toBe(true);
    expect(client.sendInterrupt()).toBe(true);
    expect(client.sendPing()).toBe(true);

    const parsedSent = ws.sent.map((s) => JSON.parse(s));
    expect(parsedSent[0].type).toBe("init");
    expect(parsedSent[1]).toEqual({
      type: "transcript",
      text: "scroll to pricing",
      final: true,
    });
    expect(parsedSent[2]).toEqual({ type: "interrupt" });
    expect(parsedSent[3]).toEqual({ type: "ping" });

    client.disconnect();
    expect(client.getState()).toBe("closed");
  });
});
