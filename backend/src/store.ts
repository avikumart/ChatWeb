import crypto from "node:crypto";
import type { ChatMessage, PageContext, SessionRecord } from "./types.js";

export interface SessionStoreOptions {
  ttlMs?: number;
  maxSessions?: number;
  cleanupIntervalMs?: number;
}

export class SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly ttlMs: number;
  private readonly maxSessions: number;
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor(options: SessionStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? 2 * 60 * 60 * 1000; // 2 hours
    this.maxSessions = options.maxSessions ?? 500;
    const intervalMs = options.cleanupIntervalMs ?? 5 * 60 * 1000;

    this.cleanupTimer = setInterval(() => {
      this.prune();
    }, intervalMs);
    this.cleanupTimer.unref();
  }

  createOrGet(sessionId?: string, page?: PageContext): SessionRecord {
    this.prune();

    if (sessionId) {
      const existing = this.sessions.get(sessionId);
      if (existing) {
        if (page) {
          existing.page = page;
          existing.pageTitle = page.title;
          existing.pageUrl = page.url;
        }
        existing.updatedAt = new Date().toISOString();
        return existing;
      }
    }

    if (this.sessions.size >= this.maxSessions) {
      this.evictOldest();
    }

    const id = sessionId?.trim() || crypto.randomUUID();
    const now = new Date().toISOString();
    const record: SessionRecord = {
      sessionId: id,
      page,
      pageTitle: page?.title ?? "Untitled Page",
      pageUrl: page?.url ?? "",
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(id, record);
    return record;
  }

  get(sessionId: string): SessionRecord | undefined {
    const record = this.sessions.get(sessionId);
    if (!record) return undefined;
    const age = Date.now() - Date.parse(record.updatedAt);
    if (age > this.ttlMs) {
      this.sessions.delete(sessionId);
      return undefined;
    }
    return record;
  }

  updatePage(sessionId: string, page: PageContext): SessionRecord {
    const record = this.createOrGet(sessionId, page);
    record.page = page;
    record.pageTitle = page.title;
    record.pageUrl = page.url;
    record.updatedAt = new Date().toISOString();
    return record;
  }

  appendMessages(sessionId: string, messages: ChatMessage[]): SessionRecord | undefined {
    const record = this.sessions.get(sessionId);
    if (!record) return undefined;
    record.messages.push(...messages);
    // Keep conversation bounded at 100 messages per session
    if (record.messages.length > 100) {
      record.messages = record.messages.slice(-100);
    }
    record.updatedAt = new Date().toISOString();
    return record;
  }

  delete(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }

  size(): number {
    return this.sessions.size;
  }

  prune(): number {
    const now = Date.now();
    let removed = 0;
    for (const [id, record] of this.sessions) {
      if (now - Date.parse(record.updatedAt) > this.ttlMs) {
        this.sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  private evictOldest(): void {
    let oldestId: string | undefined;
    let oldestTime = Infinity;
    for (const [id, record] of this.sessions) {
      const updated = Date.parse(record.updatedAt);
      if (updated < oldestTime) {
        oldestTime = updated;
        oldestId = id;
      }
    }
    if (oldestId) {
      this.sessions.delete(oldestId);
    }
  }

  dispose(): void {
    clearInterval(this.cleanupTimer);
    this.sessions.clear();
  }
}
