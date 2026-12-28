import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isAllowedOrigin,
  isPrivateOrReservedIp,
  sanitizeErrorMessage,
  SsrfError,
  validateSafeUrl,
} from "../src/security.js";

describe("security: SSRF validation", () => {
  it("blocks non-http/https protocols", async () => {
    for (const url of [
      "file:///etc/passwd",
      "ftp://example.com/resource",
      "javascript:alert(1)",
      "data:text/html,<h1>hi</h1>",
      "gopher://127.0.0.1:70/_",
    ]) {
      await assert.rejects(
        () => validateSafeUrl(url, { resolveDns: false }),
        SsrfError,
        `Expected ${url} to be blocked`
      );
    }
  });

  it("blocks localhost, internal metadata, and private IPv4/IPv6 ranges", async () => {
    const blockedUrls = [
      "http://localhost:8080/secret",
      "http://sub.localhost/test",
      "http://localhost./test",
      "http://127.0.0.1/",
      "http://127.0.1.1:3000",
      "http://0.0.0.0/",
      "http://10.0.0.5/",
      "http://172.16.0.1/",
      "http://172.31.255.254/",
      "http://192.168.1.100/",
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://100.64.0.1/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:169.254.169.254]/",
      "http://[fc00::1]/",
      "http://[fe80::1]/",
      "http://2130706433/", // decimal 127.0.0.1
      "http://0x7f000001/", // hex 127.0.0.1
      "http://0177.0.0.1/", // octal 127.0.0.1
      "http://user:pass@example.com/",
    ];

    for (const url of blockedUrls) {
      await assert.rejects(
        () => validateSafeUrl(url, { resolveDns: false }),
        SsrfError,
        `Expected ${url} to be blocked`
      );
    }
  });

  it("blocks DNS rebinding when hostname resolves to a private IP", async () => {
    await assert.rejects(
      () =>
        validateSafeUrl("https://evil.example.com/page", {
          resolveDns: true,
          lookupFn: async () => [
            { address: "93.184.216.34", family: 4 },
            { address: "127.0.0.1", family: 4 },
          ],
        }),
      SsrfError
    );

    await assert.rejects(
      () =>
        validateSafeUrl("https://meta.example.com/", {
          resolveDns: true,
          lookupFn: async () => [{ address: "169.254.169.254", family: 4 }],
        }),
      SsrfError
    );
  });

  it("allows valid public http/https URLs resolving to public IPs", async () => {
    const result = await validateSafeUrl("https://example.com/docs", {
      resolveDns: true,
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    assert.equal(result.hostname, "example.com");
    assert.equal(result.addresses[0].address, "93.184.216.34");
  });

  it("correctly classifies public vs private IPs", () => {
    assert.equal(isPrivateOrReservedIp("93.184.216.34"), false);
    assert.equal(isPrivateOrReservedIp("8.8.8.8"), false);
    assert.equal(isPrivateOrReservedIp("1.1.1.1"), false);
    assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
    assert.equal(isPrivateOrReservedIp("192.168.0.1"), true);
    assert.equal(isPrivateOrReservedIp("172.20.1.5"), true);
    assert.equal(isPrivateOrReservedIp("10.255.0.1"), true);
    assert.equal(isPrivateOrReservedIp("::1"), true);
    assert.equal(isPrivateOrReservedIp("::ffff:7f00:1"), true);
    assert.equal(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946"), false);
  });
});

describe("security: CORS & error sanitizer", () => {
  it("allows localhost, extension origins, and configured CORS_ORIGINS", () => {
    assert.equal(isAllowedOrigin(undefined), true);
    assert.equal(isAllowedOrigin("http://localhost:5173"), true);
    assert.equal(isAllowedOrigin("http://127.0.0.1:8080"), true);
    assert.equal(isAllowedOrigin("chrome-extension://abcdefghijklmnop"), true);
    assert.equal(isAllowedOrigin("moz-extension://1234-5678"), true);
    assert.equal(isAllowedOrigin("https://evil.site"), false);
    assert.equal(isAllowedOrigin("https://chatweb.app", ["https://chatweb.app"]), true);
  });

  it("redacts API keys and local filesystem paths from errors", () => {
    const raw =
      "Failed calling https://api.example.com with AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz12 and sk-proj1234567890abcdef at /Users/dev/secret/app.ts:42";
    const cleaned = sanitizeErrorMessage(new Error(raw));
    assert.equal(cleaned.includes("AIzaSy"), false);
    assert.equal(cleaned.includes("sk-proj"), false);
    assert.equal(cleaned.includes("/Users/dev"), false);
    assert.match(cleaned, /\[REDACTED_KEY\]/);
    assert.match(cleaned, /\[path\]/);
  });
});
