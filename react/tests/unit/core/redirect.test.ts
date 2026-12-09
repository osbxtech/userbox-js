import { describe, expect, it, beforeEach } from "vitest";
import {
  assertValidEnvironment,
  assertValidRedirectTo,
  assertValidReturnTo,
  assertValidSlug,
  buildAuthSurfaceUrl,
  isValidSlug,
  toSafeRedirectPath,
} from "../../../src/core/redirect";
import { isUserboxError } from "../../../src/core/errors";

describe("isValidSlug", () => {
  it("accepts ASCII lowercase alnum + hyphens", () => {
    expect(isValidSlug("acme")).toBe(true);
    expect(isValidSlug("a-b-c-2025")).toBe(true);
    expect(isValidSlug("abc")).toBe(true);
  });
  it("rejects empty / uppercase / leading hyphen / trailing hyphen / underscore", () => {
    expect(isValidSlug("")).toBe(false);
    expect(isValidSlug("Acme")).toBe(false);
    expect(isValidSlug("-acme")).toBe(false);
    expect(isValidSlug("acme-")).toBe(false);
    expect(isValidSlug("foo_bar")).toBe(false);
  });
});

describe("assertValidSlug", () => {
  it("throws misconfigured(tenantSlug) on empty slug", () => {
    try {
      assertValidSlug("");
      throw new Error("expected throw");
    } catch (err) {
      expect(isUserboxError(err)).toBe(true);
      if (isUserboxError(err) && err.kind === "misconfigured") {
        expect(err.field).toBe("tenantSlug");
      }
    }
  });
});

describe("buildAuthSurfaceUrl", () => {
  it("derives the auth-surface origin from baseUrl with the .auth. infix", () => {
    const url = buildAuthSurfaceUrl({
      tenantSlug: "acme",
      baseUrl: "https://api.userbox.app",
      path: "/login",
      returnTo: "https://acme.example.test/dashboard",
      state: "nonce-xyz",
      flowId: "flow-1",
    });
    const u = new URL(url);
    expect(u.origin).toBe("https://acme.auth.userbox.app");
    expect(u.pathname).toBe("/login");
    expect(u.searchParams.get("return_to")).toBe("https://acme.example.test/dashboard");
    expect(u.searchParams.get("state")).toBe("nonce-xyz");
    expect(u.searchParams.get("flow_id")).toBe("flow-1");
  });

  it("derives the auth-surface origin for local-dev http hosts", () => {
    const url = buildAuthSurfaceUrl({
      tenantSlug: "acme",
      baseUrl: "http://api.userbox.localhost",
      path: "/login",
      returnTo: "http://app.acme.localhost/callback",
      state: "n",
      flowId: "f",
    });
    expect(new URL(url).origin).toBe("http://acme.auth.userbox.localhost");
  });

  it("preserves the port when deriving the auth-surface origin", () => {
    const url = buildAuthSurfaceUrl({
      tenantSlug: "acme",
      baseUrl: "https://api.userbox.app:8443",
      path: "/login",
      returnTo: "https://app.userbox.app/cb",
      state: "n",
      flowId: "f",
    });
    expect(new URL(url).origin).toBe("https://acme.auth.userbox.app:8443");
  });

  it("honours baseAuthUrl override (self-hosted escape hatch)", () => {
    const url = buildAuthSurfaceUrl({
      tenantSlug: "acme",
      baseUrl: "https://api.userbox.app", // would normally derive
      baseAuthUrl: "http://acme.userbox.localhost:3000", // override wins
      path: "/signup",
      returnTo: "http://app.userbox.localhost:3001/cb",
      state: "n",
      flowId: "f",
    });
    expect(new URL(url).origin).toBe("http://acme.userbox.localhost:3000");
  });
});

describe("assertValidReturnTo", () => {
  beforeEach(() => {
    // In a node-env test window is undefined; the function is then origin-agnostic.
  });

  it("rejects cross-origin URLs when an origin is provided", () => {
    try {
      assertValidReturnTo("https://attacker.example/exfil", "https://app.example.test");
      throw new Error("expected throw");
    } catch (err) {
      expect(isUserboxError(err)).toBe(true);
    }
  });
  it("rejects long URLs", () => {
    const long = "https://app.example.test/" + "a".repeat(3000);
    try {
      assertValidReturnTo(long);
      throw new Error("expected throw");
    } catch (err) {
      expect(isUserboxError(err)).toBe(true);
    }
  });
});

describe("buildAuthSurfaceUrl environment", () => {
  const base = {
    tenantSlug: "acme",
    baseUrl: "https://api.userbox.app",
    returnTo: "https://acme.example.test/dashboard",
    state: "nonce-xyz",
    flowId: "flow-1",
  } as const;

  it("adds environment to /login and /signup when given", () => {
    for (const path of ["/login", "/signup"] as const) {
      const u = new URL(buildAuthSurfaceUrl({ ...base, path, environment: "development" }));
      expect(u.searchParams.get("environment")).toBe("development");
      expect(u.searchParams.get("return_to")).toBe(base.returnTo);
    }
  });

  it("leaves the URL unchanged without environment", () => {
    const withKey = buildAuthSurfaceUrl({ ...base, path: "/login", environment: undefined });
    const without = buildAuthSurfaceUrl({ ...base, path: "/login" });
    expect(withKey).toBe(without);
    expect(new URL(without).searchParams.has("environment")).toBe(false);
  });

  it("rejects an invalid environment as misconfigured(environment)", () => {
    for (const bad of ["Development", "dev env", "-dev", "dev-", "", "a".repeat(51)]) {
      try {
        assertValidEnvironment(bad);
        throw new Error(`expected ${bad} to be rejected`);
      } catch (err) {
        expect(isUserboxError(err)).toBe(true);
        expect((err as { field: string }).field).toBe("environment");
      }
    }
  });

  it("accepts environment slugs", () => {
    for (const ok of ["development", "staging", "dev-1", "a".repeat(50)]) {
      expect(() => assertValidEnvironment(ok)).not.toThrow();
    }
  });
});

describe("toSafeRedirectPath (open-redirect guard for the post-sign-in destination)", () => {
  const ORIGIN = "https://app.example.test";

  it.each([
    ["/", "/"],
    ["/cart", "/cart"],
    ["/cart?step=2#items", "/cart?step=2#items"],
    ["/a/../b", "/b"],
  ])("accepts %j", (value, expected) => {
    expect(toSafeRedirectPath(value, ORIGIN)).toBe(expected);
  });

  it.each([
    ["", "empty"],
    ["cart", "not starting with /"],
    ["//evil.example", "protocol-relative"],
    ["/\\evil.example", "backslash"],
    ["/\tevil", "control character"],
    ["/\n/evil.example", "newline"],
    ["https://evil.example/", "absolute URL"],
    ["https://app.example.test/cart", "absolute same-origin URL"],
    ["javascript:alert(1)", "javascript:"],
    [`/${"a".repeat(2048)}`, "too long"],
  ])("rejects %j (%s)", (value) => {
    expect(toSafeRedirectPath(value, ORIGIN)).toBeNull();
  });

  it("rejects non-strings", () => {
    expect(toSafeRedirectPath(undefined, ORIGIN)).toBeNull();
    expect(toSafeRedirectPath(42, ORIGIN)).toBeNull();
  });

  it("assertValidRedirectTo throws a misconfigured redirectTo error", () => {
    let caught: unknown;
    try {
      assertValidRedirectTo("//evil.example", ORIGIN);
    } catch (e) {
      caught = e;
    }
    expect(isUserboxError(caught)).toBe(true);
    expect(caught).toMatchObject({ kind: "misconfigured", field: "redirectTo" });
    expect(assertValidRedirectTo("/ok", ORIGIN)).toBe("/ok");
  });
});
