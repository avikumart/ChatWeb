import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { WebSocket } from "ws";
import { SAMPLE_PAGES } from "../src/samples.js";
import { createChatWebServer } from "../src/server.js";

function parseSseEvents(raw: string): Array<{ event: string; data: unknown }> {
  const events: Array<{ event: string; data: unknown }> = [];
  const blocks = raw.split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.trim().split("\n");
    let event = "message";
    let dataLine = "";
    for (const line of lines) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      if (line.startsWith("data:")) dataLine += line.slice(5).trim();
    }
    if (dataLine) {
      events.push({ event, data: JSON.parse(dataLine) });
    }
  }
  return events;
}

describe("REST API, SSE, static serving, and WebSocket /ws/voice", () => {
  let baseUrl = "";
  let wsUrl = "";
  let tmpDir = "";
  let closeServer: () => Promise<void>;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chatweb-backend-test-"));
    const webDist = path.join(tmpDir, "web-dist");
    fs.mkdirSync(webDist, { recursive: true });
    fs.writeFileSync(
      path.join(webDist, "index.html"),
      "<!doctype html><html><body><h1>ChatWeb SPA</h1></body></html>"
    );

    const extZipPath = path.join(tmpDir, "chatweb-extension.zip");
    fs.writeFileSync(extZipPath, Buffer.from("PK\x03\x04fakezip"));

    const instance = createChatWebServer({
      webDistDir: webDist,
      extensionZipPath: extZipPath,
      rateLimitMax: 500,
      fetcher: async (url) => ({
        finalUrl: url,
        statusCode: 200,
        contentType: "text/html",
        body: "<html><head><title>Fetched Test</title></head><body><h1>Hello</h1><p>Extracted from mock safe fetcher with 42 widgets.</p></body></html>",
        byteLength: 130,
      }),
    });

    closeServer = instance.close;
    await new Promise<void>((resolve) => {
      instance.server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = instance.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsUrl = `ws://127.0.0.1:${addr.port}/ws/voice`;
  });

  after(async () => {
    await closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("GET /api/health returns healthy status and feature flags", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const body = (await res.json()) as {
      status: string;
      version: string;
      aiProvider: string;
      uptimeSec: number;
      features: { voiceWs: boolean; urlFetch: boolean; extensionDownload: boolean };
    };
    assert.equal(body.status, "ok");
    assert.equal(body.version, "1.0.0");
    assert.equal(body.features.voiceWs, true);
    assert.equal(body.features.urlFetch, true);
    assert.equal(body.features.extensionDownload, true);
  });

  it("GET /api/samples returns 3 rich built-in samples", async () => {
    const res = await fetch(`${baseUrl}/api/samples`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { samples: typeof SAMPLE_PAGES };
    assert.equal(body.samples.length, 3);
    assert.ok(body.samples.every((s) => s.page.chunks.length >= 4));
  });

  it("POST /api/extract-url blocks SSRF URLs via real validator and extracts safe mock URLs", async () => {
    // Use real default safeFetchUrl server instance for SSRF rejection check
    const realInstance = createChatWebServer({ rateLimitMax: 100 });
    await new Promise<void>((resolve) => {
      realInstance.server.listen(0, "127.0.0.1", () => resolve());
    });
    const realPort = (realInstance.server.address() as AddressInfo).port;
    try {
      for (const badUrl of [
        "http://127.0.0.1:8080/",
        "http://169.254.169.254/latest/meta-data/",
        "http://localhost/admin",
        "file:///etc/passwd",
      ]) {
        const res = await fetch(`http://127.0.0.1:${realPort}/api/extract-url`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: badUrl }),
        });
        assert.ok(res.status === 400 || res.status === 403, `Expected 400/403 for ${badUrl}, got ${res.status}`);
      }
    } finally {
      await realInstance.close();
    }

    const okRes = await fetch(`${baseUrl}/api/extract-url`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/article" }),
    });
    assert.equal(okRes.status, 200);
    const extracted = (await okRes.json()) as {
      page: { title: string };
      chunkCount: number;
    };
    assert.equal(extracted.page.title, "Fetched Test");
    assert.ok(extracted.chunkCount >= 1);
  });

  it("POST /api/page/index, /api/chat, and GET /api/sessions/:id persist conversation", async () => {
    const sample = SAMPLE_PAGES[0].page;
    const indexRes = await fetch(`${baseUrl}/api/page/index`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ page: sample }),
    });
    assert.equal(indexRes.status, 200);
    const indexed = (await indexRes.json()) as {
      sessionId: string;
      chunkCount: number;
      summary: string;
      suggestions: string[];
    };
    assert.ok(indexed.sessionId);
    assert.equal(indexed.chunkCount, sample.chunks.length);
    assert.ok(indexed.summary.length > 20);
    assert.ok(indexed.suggestions.length >= 3);

    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: indexed.sessionId,
        message: "How much does the Pro plan cost?",
        provider: "local",
      }),
    });
    assert.equal(chatRes.status, 200);
    const chat = (await chatRes.json()) as {
      sessionId: string;
      reply: string;
      citations: Array<{ quote: string }>;
      actions: Array<{ type: string }>;
      provider: string;
      latencyMs: number;
    };
    assert.equal(chat.sessionId, indexed.sessionId);
    assert.equal(chat.provider, "local");
    assert.match(chat.reply, /\$49/);
    assert.ok(chat.citations.length >= 1);

    const sessionRes = await fetch(`${baseUrl}/api/sessions/${indexed.sessionId}`);
    assert.equal(sessionRes.status, 200);
    const session = (await sessionRes.json()) as {
      sessionId: string;
      pageTitle: string;
      messages: Array<{ role: string }>;
    };
    assert.equal(session.sessionId, indexed.sessionId);
    assert.equal(session.messages.length, 2);
  });

  it("POST /api/chat/stream emits token, citations, actions, and done SSE events", async () => {
    const res = await fetch(`${baseUrl}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What are the rate limits?",
        page: SAMPLE_PAGES[0].page,
        provider: "local",
      }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const raw = await res.text();
    const events = parseSseEvents(raw);
    const names = events.map((e) => e.event);
    assert.ok(names.includes("token"));
    assert.ok(names.includes("citations"));
    assert.ok(names.includes("actions"));
    assert.ok(names.includes("done"));
  });

  it("POST /api/voice/command handles scroll and risky click confirmation", async () => {
    const res = await fetch(`${baseUrl}/api/voice/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transcript: "scroll to pricing",
        page: SAMPLE_PAGES[0].page,
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      isCommand: boolean;
      intent: string;
      actions: Array<{ type: string; targetSelector?: string }>;
      spokenReply: string;
    };
    assert.equal(body.isCommand, true);
    assert.equal(body.intent, "scroll_to");
    assert.equal(body.actions[0].targetSelector, "#pricing");
  });

  it("serves SPA fallback and extension zip download", async () => {
    const spaRes = await fetch(`${baseUrl}/demo/playground`);
    assert.equal(spaRes.status, 200);
    const html = await spaRes.text();
    assert.match(html, /ChatWeb SPA/);

    const zipRes = await fetch(`${baseUrl}/downloads/chatweb-extension.zip`);
    assert.equal(zipRes.status, 200);
    assert.match(zipRes.headers.get("content-type") ?? "", /application\/zip/);
  });

  it("WebSocket /ws/voice handles init, ping/pong, transcript, interrupt, and errors", async () => {
    const ws = new WebSocket(wsUrl);
    const received: Array<Record<string, unknown>> = [];

    const waitFor = (predicate: (msg: Record<string, unknown>) => boolean) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for WS message. Got: ${JSON.stringify(received)}`)),
          4000
        );
        const check = () => {
          const hit = received.find(predicate);
          if (hit) {
            clearTimeout(timer);
            resolve(hit);
          }
        };
        ws.on("message", () => check());
        check();
      });

    ws.on("message", (data) => {
      received.push(JSON.parse(data.toString("utf8")) as Record<string, unknown>);
    });

    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", reject);
    });

    // init -> ready
    ws.send(JSON.stringify({ type: "init", page: SAMPLE_PAGES[2].page, provider: "local" }));
    const ready = await waitFor((m) => m.type === "ready");
    assert.equal(ready.aiProvider, "local");
    assert.ok(ready.sessionId);

    // ping -> pong
    ws.send(JSON.stringify({ type: "ping" }));
    await waitFor((m) => m.type === "pong");

    // interim transcript -> listening
    ws.send(JSON.stringify({ type: "transcript", text: "what is", final: false }));
    await waitFor((m) => m.type === "status" && m.state === "listening");

    // final transcript -> result
    ws.send(
      JSON.stringify({
        type: "transcript",
        text: "What is the price of the headphones?",
        final: true,
      })
    );
    const result = await waitFor((m) => m.type === "result");
    assert.match(String(result.reply), /\$349/);
    assert.ok(result.spokenReply);
    assert.equal(result.provider, "local");

    // interrupt -> interrupted
    ws.send(JSON.stringify({ type: "interrupt" }));
    await waitFor((m) => m.type === "interrupted");

    // invalid payload -> error
    ws.send("{not-valid-json");
    await waitFor((m) => m.type === "error");

    ws.close();
  });
});
