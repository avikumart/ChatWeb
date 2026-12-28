import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  generateChatAnswer,
  generateLocalAnswer,
  resolveProvider,
} from "../src/providers.js";
import { SAMPLE_PAGES } from "../src/samples.js";
import { parseVoiceCommand } from "../src/voiceIntent.js";

const apiDocsSample = SAMPLE_PAGES.find((s) => s.id === "api-docs")!.page;
const productSample = SAMPLE_PAGES.find((s) => s.id === "ecommerce-product")!.page;

describe("voiceIntent parser", () => {
  it("detects scroll, top/bottom, highlight, read aloud, clear, settings, stop speaking", () => {
    const scrollDown = parseVoiceCommand("scroll down", apiDocsSample);
    assert.equal(scrollDown.isCommand, true);
    assert.equal(scrollDown.actions[0].type, "scroll");
    assert.equal(scrollDown.actions[0].direction, "down");

    const scrollTop = parseVoiceCommand("go to top", apiDocsSample);
    assert.equal(scrollTop.isCommand, true);
    assert.equal(scrollTop.actions[0].direction, "top");

    const scrollTo = parseVoiceCommand("scroll to pricing", apiDocsSample);
    assert.equal(scrollTo.isCommand, true);
    assert.equal(scrollTo.intent, "scroll_to");
    assert.equal(scrollTo.actions[0].targetSelector, "#pricing");

    const highlight = parseVoiceCommand("highlight rate limits", apiDocsSample);
    assert.equal(highlight.isCommand, true);
    assert.equal(highlight.actions[0].type, "highlight");
    assert.equal(highlight.actions[0].targetSelector, "#rate-limits");

    const readAloud = parseVoiceCommand("read the overview aloud", apiDocsSample);
    assert.equal(readAloud.isCommand, true);
    assert.ok(readAloud.actions.some((a) => a.type === "read_aloud"));

    const clear = parseVoiceCommand("clear highlights", apiDocsSample);
    assert.equal(clear.isCommand, true);
    assert.equal(clear.actions[0].type, "clear_highlights");

    const settings = parseVoiceCommand("open settings", apiDocsSample);
    assert.equal(settings.isCommand, true);
    assert.equal(settings.actions[0].type, "open_settings");

    const stop = parseVoiceCommand("stop speaking", apiDocsSample);
    assert.equal(stop.isCommand, true);
    assert.equal(stop.actions[0].type, "stop_speaking");

    const summarize = parseVoiceCommand("summarize this page", apiDocsSample);
    assert.equal(summarize.isCommand, true);
    assert.equal(summarize.intent, "summarize");
  });

  it("marks risky clicks and submits with requiresConfirm: true", () => {
    const buy = parseVoiceCommand("click buy now", productSample);
    assert.equal(buy.isCommand, true);
    assert.equal(buy.actions[0].type, "click");
    assert.equal(buy.actions[0].requiresConfirm, true);
    assert.equal(buy.actions[0].targetSelector, "#buy-now");

    const cart = parseVoiceCommand("add to cart", productSample);
    assert.equal(cart.isCommand, true);
    assert.equal(cart.actions[0].requiresConfirm, true);

    const safe = parseVoiceCommand("click view changelog", apiDocsSample);
    assert.equal(safe.isCommand, true);
    assert.equal(safe.actions[0].requiresConfirm, undefined);
    assert.equal(safe.actions[0].targetSelector, "#view-changelog");
  });

  it("returns isCommand: false for regular Q&A questions", () => {
    const q = parseVoiceCommand("What is the battery life of these headphones?", productSample);
    assert.equal(q.isCommand, false);
    assert.equal(q.intent, "question");
    assert.equal(q.actions.length, 0);
  });
});

describe("providers: local grounded Q&A & routing", () => {
  it("answers factual questions with grounded citations and streams tokens", async () => {
    const streamed: string[] = [];
    const result = await generateChatAnswer({
      message: "What is the battery life?",
      page: productSample,
      provider: "local",
      onToken(chunk) {
        streamed.push(chunk);
      },
    });

    assert.equal(result.provider, "local");
    assert.match(result.reply, /45 hours/i);
    assert.ok(result.citations.length > 0);
    assert.equal(streamed.join(""), result.reply);
  });

  it("summarizes pages and lists interactive actions with zero API keys", () => {
    const summary = generateLocalAnswer("Summarize this page", apiDocsSample, false);
    assert.match(summary.reply, /CloudPulse/i);
    assert.ok(summary.citations.length >= 2);

    const actions = generateLocalAnswer("What actions are on this page?", apiDocsSample, false);
    assert.match(actions.reply, /Get API Key/i);
    assert.match(actions.reply, /Contact Sales/i);
  });

  it("resolves providers safely without leaking or forcing unavailable remote keys", () => {
    const oldGemini = process.env.GEMINI_API_KEY;
    const oldOpenai = process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;

    try {
      assert.equal(resolveProvider("auto").provider, "local");
      assert.equal(resolveProvider("gemini").provider, "local");
      assert.equal(resolveProvider("gemini", "AIzaFakeKeyForRoutingTest").provider, "gemini");
      assert.equal(resolveProvider("openai", "sk-fakekeyforroutingtest").provider, "openai");
      assert.equal(resolveProvider("local", "sk-ignored").provider, "local");
    } finally {
      if (oldGemini !== undefined) process.env.GEMINI_API_KEY = oldGemini;
      if (oldOpenai !== undefined) process.env.OPENAI_API_KEY = oldOpenai;
    }
  });
});
