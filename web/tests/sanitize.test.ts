import { describe, expect, it } from "vitest";
import {
  buildPageFromPaste,
  escapeHtml,
  isSafeUrl,
  sanitizeHtml,
} from "../src/utils/sanitize";

describe("HTML sanitization & XSS protection", () => {
  it("strips script tags, inline event handlers, iframes, objects, and SVG payloads", () => {
    const dirty = `
      <div>
        <h2>Safe Heading</h2>
        <script>alert('xss')</script>
        <p onclick="evil()">Hello <img src="x" onerror="alert(1)" alt="pic" /></p>
        <iframe src="https://evil.example"></iframe>
        <svg onload="alert(2)"><circle /></svg>
        <object data="evil.swf"></object>
        <style>body { display:none; }</style>
        <form action="https://phish.example"><input name="pw" /></form>
      </div>
    `;
    const clean = sanitizeHtml(dirty);
    expect(clean).toContain("<h2>Safe Heading</h2>");
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/onclick=/i);
    expect(clean).not.toMatch(/onerror=/i);
    expect(clean).not.toMatch(/onload=/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).not.toMatch(/<svg/i);
    expect(clean).not.toMatch(/<object/i);
    expect(clean).not.toMatch(/<style/i);
    expect(clean).not.toMatch(/<form/i);
  });

  it("blocks javascript:, vbscript:, and data: URLs in links and images", () => {
    const dirty = `
      <a href="javascript:alert(1)">Bad JS</a>
      <a href="java\tscript:alert(2)">Obfuscated JS</a>
      <a href="data:text/html,<script>alert(3)</script>">Bad Data</a>
      <a href="https://example.com/docs">Safe Link</a>
      <img src="data:image/svg+xml,<svg onload=alert(1)>" alt="bad" />
    `;
    const clean = sanitizeHtml(dirty);
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("data:text/html");
    expect(clean).not.toContain("data:image");
    expect(clean).toContain('href="https://example.com/docs"');
    expect(clean).toContain('rel="noopener noreferrer nofollow"');
  });

  it("validates URL safety accurately", () => {
    expect(isSafeUrl("https://chatweb.app/docs")).toBe(true);
    expect(isSafeUrl("http://example.com")).toBe(true);
    expect(isSafeUrl("#pricing", true)).toBe(true);
    expect(isSafeUrl("#pricing", false)).toBe(false);
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeUrl("data:text/html,hi")).toBe(false);
  });

  it("escapes plain text safely", () => {
    expect(escapeHtml(`<img src=x onerror="1">`)).toBe(
      "&lt;img src=x onerror=&quot;1&quot;&gt;",
    );
  });

  it("parses pasted plain text and HTML into chunked PageContext safely", () => {
    const textPage = buildPageFromPaste(
      "# Overview\n\nChatWeb lets you talk to any webpage.\n\n## Pricing\n\nFree tier includes local grounded mode.",
    );
    expect(textPage.title).toBe("Overview");
    expect(textPage.chunks.length).toBe(2);
    expect(textPage.chunks[1].heading).toBe("Pricing");

    const htmlPage = buildPageFromPaste(
      `<h1>Docs</h1><script>window.pwn=1</script><p>Fast voice extraction for modern web apps.</p>`,
    );
    expect(htmlPage.title).toBe("Docs");
    expect(htmlPage.html).not.toContain("<script");
    expect(htmlPage.chunks.length).toBeGreaterThanOrEqual(1);
  });
});
