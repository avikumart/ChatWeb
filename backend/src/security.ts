import type { LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { LookupFunction } from "node:net";
import type { CorsOptions } from "cors";
import type { NextFunction, Request, Response } from "express";

export class SsrfError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 403) {
    super(message);
    this.name = "SsrfError";
    this.statusCode = statusCode;
  }
}

export interface DnsLookupEntry {
  address: string;
  family: number;
}

export type DnsResolver = (hostname: string) => Promise<DnsLookupEntry[]>;

export interface ValidateUrlOptions {
  resolveDns?: boolean;
  lookupFn?: DnsResolver;
}

export interface ValidatedUrlResult {
  url: URL;
  hostname: string;
  addresses: DnsLookupEntry[];
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "kubernetes.default",
  "kubernetes.default.svc",
  "0.0.0.0",
  "::",
  "::1",
]);

const ALLOWED_CONTENT_TYPES = [
  "text/html",
  "text/plain",
  "application/xhtml+xml",
  "application/xml",
  "text/xml",
  "application/json",
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    result = (result << 8) | num;
  }
  return result >>> 0;
}

function isIpv4InCidr(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null) return false;
  if (prefixLen === 0) return true;
  const mask = (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateOrReservedIpv4(ip: string): boolean {
  const int = ipv4ToInt(ip);
  if (int === null) return true;

  const blockedRanges: Array<[string, number]> = [
    ["0.0.0.0", 8],       // This network / unspecified
    ["10.0.0.0", 8],      // RFC 1918 private
    ["100.64.0.0", 10],   // CGNAT (RFC 6598)
    ["127.0.0.0", 8],     // Loopback
    ["169.254.0.0", 16],  // Link-local & cloud metadata (169.254.169.254)
    ["172.16.0.0", 12],   // RFC 1918 private
    ["192.0.0.0", 24],    // IETF protocol assignments
    ["192.0.2.0", 24],    // TEST-NET-1
    ["192.168.0.0", 16],  // RFC 1918 private
    ["198.18.0.0", 15],   // Benchmarking
    ["198.51.100.0", 24], // TEST-NET-2
    ["203.0.113.0", 24],  // TEST-NET-3
    ["224.0.0.0", 4],     // Multicast
    ["240.0.0.0", 4],     // Reserved / broadcast
  ];

  return blockedRanges.some(([base, prefix]) => isIpv4InCidr(int, base, prefix));
}

function expandIpv6(ip: string): number[] | null {
  let normalized = ip.toLowerCase();
  const zoneIdx = normalized.indexOf("%");
  if (zoneIdx !== -1) normalized = normalized.slice(0, zoneIdx);

  // Handle embedded dotted-quad IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.includes(".")) {
    const tail = normalized.slice(lastColon + 1);
    const v4Int = ipv4ToInt(tail);
    if (v4Int === null) return null;
    const high = ((v4Int >>> 16) & 0xffff).toString(16);
    const low = (v4Int & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];

  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0) return null;
  if (halves.length === 1 && left.length !== 8) return null;

  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;

  const values: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    values.push(parseInt(group, 16));
  }
  return values;
}

export function isPrivateOrReservedIpv6(ip: string): boolean {
  const groups = expandIpv6(ip);
  if (!groups) return true;

  // :: (unspecified) and ::1 (loopback)
  const allFirst7Zero = groups.slice(0, 7).every((g) => g === 0);
  if (allFirst7Zero && (groups[7] === 0 || groups[7] === 1)) {
    return true;
  }

  // IPv4-mapped IPv6 ::ffff:a.b.c.d (or 64:ff9b:: NAT64)
  const isV4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  const isV4Compatible =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0;
  const isNat64 =
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0;

  if (isV4Mapped || isV4Compatible || isNat64) {
    const a = (groups[6] >>> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >>> 8) & 0xff;
    const d = groups[7] & 0xff;
    return isPrivateOrReservedIpv4(`${a}.${b}.${c}.${d}`);
  }

  // fc00::/7 (Unique Local Address)
  if ((groups[0] & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (Link-local)
  if ((groups[0] & 0xffc0) === 0xfe80) return true;

  // fec0::/10 (Deprecated site-local)
  if ((groups[0] & 0xffc0) === 0xfec0) return true;

  // ff00::/8 (Multicast)
  if ((groups[0] & 0xff00) === 0xff00) return true;

  // 2001:db8::/32 (Documentation)
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;

  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, "");
  const version = net.isIP(cleaned);
  if (version === 4) return isPrivateOrReservedIpv4(cleaned);
  if (version === 6) return isPrivateOrReservedIpv6(cleaned);
  return true;
}

function isObfuscatedNumericHost(hostname: string): boolean {
  // Blocks decimal (2130706433), hex (0x7f000001), octal (0177.0.0.1), or short IPv4 (127.1)
  if (/^\d+$/.test(hostname)) return true;
  if (/^0x[0-9a-f]+$/i.test(hostname)) return true;
  const parts = hostname.split(".");
  if (parts.length >= 2 && parts.length <= 4 && parts.every((p) => /^(0x[0-9a-f]+|\d+)$/i.test(p))) {
    // If it's not a plain canonical dotted-decimal IPv4, block obfuscated form
    if (parts.length !== 4 || parts.some((p) => p.startsWith("0x") || p.startsWith("0X") || (p.length > 1 && p.startsWith("0")))) {
      return true;
    }
  }
  return false;
}

export function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

const defaultDnsResolver: DnsResolver = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

export async function validateSafeUrl(
  rawUrl: string,
  options: ValidateUrlOptions = {}
): Promise<ValidatedUrlResult> {
  const { resolveDns = true, lookupFn = defaultDnsResolver } = options;

  let trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new SsrfError("URL is required.", 400);
  }
  if (trimmed.length > 2048) {
    throw new SsrfError("URL is too long.", 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SsrfError("Invalid URL format. Include http:// or https://.", 400);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfError(`Blocked URL protocol "${parsed.protocol}". Only http and https are allowed.`, 403);
  }

  if (parsed.username || parsed.password) {
    throw new SsrfError("URLs with embedded credentials are not allowed.", 403);
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) {
    throw new SsrfError("URL hostname is missing.", 400);
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".arpa")
  ) {
    throw new SsrfError("Access to local or internal hosts is blocked.", 403);
  }

  if (isObfuscatedNumericHost(hostname)) {
    throw new SsrfError("Obfuscated numeric IP hostnames are blocked.", 403);
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new SsrfError("Access to private, loopback, or reserved IP addresses is blocked.", 403);
    }
    return {
      url: parsed,
      hostname,
      addresses: [{ address: hostname, family: ipVersion }],
    };
  }

  if (!resolveDns) {
    return { url: parsed, hostname, addresses: [] };
  }

  let addresses: DnsLookupEntry[];
  try {
    addresses = await lookupFn(hostname);
  } catch {
    throw new SsrfError(`Unable to resolve hostname "${hostname}".`, 400);
  }

  if (!addresses.length) {
    throw new SsrfError(`Hostname "${hostname}" resolved to no IP addresses.`, 400);
  }

  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new SsrfError(
        `Hostname "${hostname}" resolves to a blocked private or reserved IP address.`,
        403
      );
    }
  }

  return { url: parsed, hostname, addresses };
}

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  userAgent?: string;
  lookupFn?: DnsResolver;
}

export interface SafeFetchResult {
  finalUrl: string;
  statusCode: number;
  contentType: string;
  body: string;
  byteLength: number;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_REDIRECTS = 5;

function createPinnedLookup(pinned: DnsLookupEntry): LookupFunction {
  return (_hostname, options, callback) => {
    if (typeof options === "object" && options !== null && options.all) {
      const addrs: LookupAddress[] = [{ address: pinned.address, family: pinned.family }];
      callback(null, addrs as unknown as string, pinned.family);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };
}

function requestOnce(
  validated: ValidatedUrlResult,
  options: { maxBytes: number; timeoutMs: number; userAgent: string }
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const pinned = validated.addresses[0];
    if (!pinned) {
      reject(new SsrfError("No validated IP address available for request.", 403));
      return;
    }

    const isHttps = validated.url.protocol === "https:";
    const transport = isHttps ? https : http;

    const req = transport.request(
      {
        protocol: validated.url.protocol,
        hostname: validated.hostname,
        port: validated.url.port || (isHttps ? 443 : 80),
        path: `${validated.url.pathname}${validated.url.search}`,
        method: "GET",
        headers: {
          "User-Agent": options.userAgent,
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
          "Accept-Language": "en-US,en;q=0.8",
          "Accept-Encoding": "identity",
        },
        lookup: createPinnedLookup(pinned),
        timeout: options.timeoutMs,
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        // Skip body reading for redirect responses
        if (statusCode >= 300 && statusCode < 400 && res.headers.location) {
          res.resume();
          resolve({ statusCode, headers: res.headers, body: Buffer.alloc(0) });
          return;
        }

        const contentLengthHeader = res.headers["content-length"];
        if (contentLengthHeader) {
          const declared = Number(contentLengthHeader);
          if (Number.isFinite(declared) && declared > options.maxBytes) {
            res.destroy();
            reject(new SsrfError(`Response exceeds maximum allowed size (${options.maxBytes} bytes).`, 413));
            return;
          }
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on("data", (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > options.maxBytes) {
            res.destroy();
            reject(new SsrfError(`Response exceeds maximum allowed size (${options.maxBytes} bytes).`, 413));
            return;
          }
          chunks.push(chunk);
        });

        res.on("end", () => {
          resolve({
            statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });

        res.on("error", (err) => {
          reject(err);
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new SsrfError("Request timed out while fetching target URL.", 504));
    });

    req.on("error", (err) => {
      reject(err);
    });

    req.end();
  });
}

export async function safeFetchUrl(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const userAgent =
    options.userAgent ?? "ChatWebBot/1.0 (+https://github.com/chatweb; SSRF-safe reader)";

  let currentUrl = rawUrl;
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new SsrfError("Request timed out while fetching target URL.", 504);
    }

    const validated = await validateSafeUrl(currentUrl, {
      resolveDns: true,
      lookupFn: options.lookupFn,
    });

    const response = await requestOnce(validated, {
      maxBytes,
      timeoutMs: remainingMs,
      userAgent,
    });

    if (
      response.statusCode >= 300 &&
      response.statusCode < 400 &&
      response.headers.location
    ) {
      if (hop === maxRedirects) {
        throw new SsrfError("Too many redirects while fetching URL.", 400);
      }
      currentUrl = new URL(response.headers.location, validated.url).toString();
      continue;
    }

    if (response.statusCode >= 400) {
      throw new SsrfError(
        `Target server returned HTTP ${response.statusCode}.`,
        502
      );
    }

    const rawContentType = String(response.headers["content-type"] ?? "text/plain");
    const contentType = rawContentType.split(";")[0].trim().toLowerCase();
    const isAllowed = ALLOWED_CONTENT_TYPES.some((t) => contentType === t || contentType.startsWith("text/"));
    if (!isAllowed) {
      throw new SsrfError(
        `Unsupported content type "${contentType}". Only text/HTML pages can be extracted.`,
        415
      );
    }

    return {
      finalUrl: validated.url.toString(),
      statusCode: response.statusCode,
      contentType,
      body: response.body.toString("utf8"),
      byteLength: response.body.length,
    };
  }

  throw new SsrfError("Too many redirects while fetching URL.", 400);
}

export function isAllowedOrigin(origin: string | undefined, extraOrigins: string[] = []): boolean {
  if (!origin) return true;

  const trimmed = origin.trim();
  if (
    trimmed.startsWith("chrome-extension://") ||
    trimmed.startsWith("moz-extension://") ||
    trimmed.startsWith("safari-web-extension://")
  ) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    const host = normalizeHostname(parsed.hostname);
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (host === "localhost" || host === "127.0.0.1" || host === "::1")
    ) {
      return true;
    }
  } catch {
    return false;
  }

  if (extraOrigins.includes("*")) return true;
  return extraOrigins.includes(trimmed);
}

export function parseCorsOriginsEnv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function createCorsOptions(extraOrigins?: string[]): CorsOptions {
  const configured = extraOrigins ?? parseCorsOriginsEnv(process.env.CORS_ORIGINS);
  return {
    origin(origin, callback) {
      if (isAllowedOrigin(origin, configured)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-API-Key", "X-Provider"],
    credentials: false,
    maxAge: 600,
  };
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), payment=()");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("X-XSS-Protection", "0");
  next();
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  keyPrefix?: string;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: RateLimiterOptions) {
  const { windowMs, max, keyPrefix = "global" } = options;
  const buckets = new Map<string, RateBucket>();

  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }, Math.max(windowMs, 30_000));
  cleanupInterval.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    const key = `${keyPrefix}:${clientIp}`;

    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error: "Too many requests. Please try again shortly.",
        retryAfterSec,
      });
      return;
    }

    next();
  };
}

export function sanitizeErrorMessage(err: unknown, fallback = "An unexpected error occurred."): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : fallback;

  let cleaned = raw
    // Redact common API key formats
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, "[REDACTED_KEY]")
    .replace(/sk-[0-9A-Za-z_-]{12,}/g, "[REDACTED_KEY]")
    .replace(/Bearer\s+[0-9A-Za-z._-]+/gi, "Bearer [REDACTED]")
    .replace(/x-goog-api-key[:=]\s*\S+/gi, "x-goog-api-key: [REDACTED]")
    // Remove Unix/Windows local file paths
    .replace(/\/(?:Users|home|app|var|tmp|opt)\/[^\s:)"']+/g, "[path]")
    // Collapse whitespace
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return fallback;
  return cleaned.length > 260 ? `${cleaned.slice(0, 257)}...` : cleaned;
}

export function sanitizeUrlForDisplay(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("#")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}
