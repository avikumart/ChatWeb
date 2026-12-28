import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  buildHeaders,
  buildWsUrl,
  ChatWebApiClient,
} from '../src/api/client';

describe('ChatWebApiClient', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('converts HTTP/HTTPS backend URLs to WS/WSS voice endpoints', () => {
    expect(buildWsUrl('http://localhost:8080/')).toBe('ws://localhost:8080/ws/voice');
    expect(buildWsUrl('https://chatweb-abc.run.app')).toBe('wss://chatweb-abc.run.app/ws/voice');
  });

  it('includes X-API-Key header only when a BYOK API key is provided', () => {
    expect(buildHeaders('')).toEqual({ 'Content-Type': 'application/json' });
    expect(buildHeaders('sk-test-123')).toEqual({
      'Content-Type': 'application/json',
      'X-API-Key': 'sk-test-123',
    });
  });

  it('sends provider, voiceMode, and BYOK apiKey on POST /api/chat', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          sessionId: 'sess-1',
          reply: 'Grounded answer',
          citations: [],
          actions: [],
          suggestions: [],
          provider: 'local',
          latencyMs: 12,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const client = new ChatWebApiClient({
      backendUrl: 'http://localhost:8080/',
      provider: 'gemini',
      apiKey: 'gem-key-xyz',
    });

    const resp = await client.chat({
      message: 'Summarize this page',
      voiceMode: true,
    });

    expect(resp.sessionId).toBe('sess-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:8080/api/chat');
    expect((init?.headers as Record<string, string>)['X-API-Key']).toBe('gem-key-xyz');
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      message: 'Summarize this page',
      voiceMode: true,
      provider: 'gemini',
      apiKey: 'gem-key-xyz',
    });
  });

  it('handles offline network failures with ApiError(offline: true)', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const client = new ChatWebApiClient({
      backendUrl: 'http://localhost:8080',
      provider: 'auto',
      apiKey: '',
    });

    await expect(client.health()).rejects.toMatchObject({
      name: 'ApiError',
      offline: true,
    } satisfies Partial<ApiError>);
  });

  it('parses SSE events from POST /api/chat/stream', async () => {
    const ssePayload = [
      'event: token\ndata: {"text":"Hello "}\n\n',
      'event: token\ndata: {"text":"ChatWeb"}\n\n',
      'event: citations\ndata: [{"chunkId":"c1","quote":"voice web","selector":"#h1"}]\n\n',
      'event: actions\ndata: [{"type":"scroll","targetSelector":"#h1"}]\n\n',
      'event: done\ndata: {"sessionId":"s2","provider":"local","latencyMs":8}\n\n',
    ].join('');

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(ssePayload));
        controller.close();
      },
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    );

    const client = new ChatWebApiClient({
      backendUrl: 'http://localhost:8080',
      provider: 'local',
      apiKey: '',
    });

    const tokens: string[] = [];
    let citationCount = 0;
    let actionCount = 0;
    let doneSession = '';

    await client.chatStream(
      { message: 'Hi' },
      {
        onToken: (t) => tokens.push(t),
        onCitations: (c) => (citationCount = c.length),
        onActions: (a) => (actionCount = a.length),
        onDone: (d) => (doneSession = d.sessionId || ''),
      }
    );

    expect(tokens.join('')).toBe('Hello ChatWeb');
    expect(citationCount).toBe(1);
    expect(actionCount).toBe(1);
    expect(doneSession).toBe('s2');
  });
});
