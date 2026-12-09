import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { RefreshEngine, type RefreshEngineOptions, type Session } from "../../../src/core/refresh-engine";
import { MemoryStore } from "../../../src/core/session-store";

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

const NOW = 1_000_000;

function refreshOk(n: number): Response {
  return json(200, { access_token: makeJwt({ sub: "u1", tid: "t1", exp: 9_999_999_999, n }), expires_in: 900 });
}

function cookieOptions(overrides: Partial<RefreshEngineOptions> = {}): RefreshEngineOptions {
  return {
    tenantSlug: "acme",
    baseUrl: "https://api.example.test",
    refreshUrl: "https://app.example.test/api/auth/refresh",
    tokenStorage: "cookie",
    sessionStore: new MemoryStore(),
    refreshThresholdPct: 0.2,
    proactiveSkewMs: 5_000,
    onSession: vi.fn(),
    onSessionExpired: vi.fn(),
    onError: vi.fn(),
    now: () => NOW,
    ...overrides,
  };
}

function session(expiresInMs: number): Session {
  return {
    accessToken: "at-current",
    accessTokenExpiresAt: NOW + expiresInMs,
    refreshExpiresAt: NOW + 7 * 24 * 3600_000,
    user: { id: "u1", tenantId: "t1", email: null, fullName: null },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("RefreshEngine: signed-out answer", () => {
  it("treats { signed_in: false } from a visitor as signed out, with no error and no expiry callback", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json(200, { signed_in: false }));
    const opts = cookieOptions();
    const engine = new RefreshEngine(opts);
    const result = await engine.refresh();
    expect(result.kind).toBe("permanent_fail");
    expect(opts.onError).not.toHaveBeenCalled();
    expect(opts.onSessionExpired).not.toHaveBeenCalled();
    expect(engine.isPermanentlyFailed()).toBe(true);
    // Latched: no retry loop.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    engine.dispose();
  });

  it("reports a session that ended (signed_in: false while signed in) as expired", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json(200, { signed_in: false }));
    const opts = cookieOptions();
    const engine = new RefreshEngine(opts);
    engine.primeSession(session(900_000));
    await engine.refresh();
    expect(opts.onSessionExpired).toHaveBeenCalledTimes(1);
    expect(opts.onError).toHaveBeenCalledWith(expect.objectContaining({ kind: "refresh_failed", code: "NO_SESSION" }));
    engine.dispose();
  });

  it("memory mode without a refresh token sends no request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const opts = cookieOptions({ tokenStorage: "memory", refreshUrl: "https://api.example.test/v1/auth/refresh" });
    const engine = new RefreshEngine(opts);
    const result = await engine.refresh();
    expect(result.kind).toBe("permanent_fail");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(opts.onError).not.toHaveBeenCalled();
    expect(opts.onSessionExpired).not.toHaveBeenCalled();
    engine.dispose();
  });
});

describe("RefreshEngine.getAccessToken", () => {
  it("returns the current token without a request while it is valid for longer than minValidityMs", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const engine = new RefreshEngine(cookieOptions());
    engine.primeSession(session(300_000));
    await expect(engine.getAccessToken({ minValidityMs: 30_000 })).resolves.toBe("at-current");
    expect(fetchSpy).not.toHaveBeenCalled();
    engine.dispose();
  });

  it("refreshes a token close to expiry, once for concurrent callers", async () => {
    let calls = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => refreshOk(++calls));
    const engine = new RefreshEngine(cookieOptions());
    engine.primeSession(session(10_000));
    const tokens = await Promise.all([
      engine.getAccessToken({ minValidityMs: 30_000 }),
      engine.getAccessToken({ minValidityMs: 30_000 }),
      engine.getAccessToken({ minValidityMs: 30_000 }),
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(new Set(tokens).size).toBe(1);
    expect(tokens[0]).toBe(makeJwt({ sub: "u1", tid: "t1", exp: 9_999_999_999, n: 1 }));
    engine.dispose();
  });

  it("refreshes an expired token", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => refreshOk(1));
    const engine = new RefreshEngine(cookieOptions());
    engine.primeSession(session(-1_000));
    const token = await engine.getAccessToken({ minValidityMs: 30_000 });
    expect(token).toBe(makeJwt({ sub: "u1", tid: "t1", exp: 9_999_999_999, n: 1 }));
    engine.dispose();
  });

  it("forceRefresh refreshes a valid token", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => refreshOk(2));
    const engine = new RefreshEngine(cookieOptions());
    engine.primeSession(session(600_000));
    const token = await engine.getAccessToken({ minValidityMs: 30_000, forceRefresh: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(token).toBe(makeJwt({ sub: "u1", tid: "t1", exp: 9_999_999_999, n: 2 }));
    engine.dispose();
  });

  it("joins the bootstrap refresh when called before there is a session", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => refreshOk(3));
    const engine = new RefreshEngine(cookieOptions());
    const bootstrap = engine.refresh();
    const token = await engine.getAccessToken({ minValidityMs: 30_000 });
    await bootstrap;
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(token).toBe(makeJwt({ sub: "u1", tid: "t1", exp: 9_999_999_999, n: 3 }));
    engine.dispose();
  });

  it("returns null for a signed-out visitor, without a second request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json(200, { signed_in: false }));
    const engine = new RefreshEngine(cookieOptions());
    await engine.refresh();
    await expect(engine.getAccessToken({ minValidityMs: 30_000 })).resolves.toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    engine.dispose();
  });

  it("returns null when the refresh fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json(401, { code: "REFRESH_REJECTED", error: "no" }));
    const engine = new RefreshEngine(cookieOptions());
    engine.primeSession(session(1_000));
    await expect(engine.getAccessToken({ minValidityMs: 30_000 })).resolves.toBeNull();
    engine.dispose();
  });

  it("returns null after endSession() (sign-out)", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const engine = new RefreshEngine(cookieOptions());
    engine.primeSession(session(600_000));
    engine.endSession();
    await expect(engine.getAccessToken({ minValidityMs: 30_000 })).resolves.toBeNull();
    expect(engine.getSession()).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    engine.dispose();
  });
});
