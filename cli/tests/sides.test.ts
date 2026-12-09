import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Flags } from "../src/bin.js";
import { doctor } from "../src/commands/doctor.js";
import { init } from "../src/commands/init.js";
import { saveCredentials } from "../src/credentials.js";
import { parseEnv } from "../src/envfile.js";
import type { Output } from "../src/output.js";
import { detectProjectSide } from "../src/project.js";

const API = "https://api.test.example.dev";
const flags: Flags = { json: true, yes: false, force: false, skipInstall: true, invite: [], goLive: false, workspacesWrite: false };
const environments = [{ id: "env-prod", name: "Production", slug: "production", type: "production", isDefault: true }];
// Obviously fake, not in the real key shape.
const FAKE_KEY = "fake-test-key-not-real";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

interface Doc {
  side?: string;
  redirectDomain?: string | null;
  apiKeyCreated?: boolean;
  apiKeyScopes?: string[] | null;
  files?: { written: string[] };
  checks?: { name: string; status: string; message: string; hint?: string }[];
}

let dir: string;
let cwd: string;
let calls: { url: string; method: string }[];
let steps: string[];
let warnings: string[];
let doc: Doc;
let missingScopes: Set<string>;
const out: Output = {
  json: true,
  step: (m) => steps.push(m),
  warn: (m) => warnings.push(m),
  done: (r) => (doc = r as Doc),
};

function pkg(deps: Record<string, string>): void {
  writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: deps }));
}

function nextApp(): void {
  pkg({ next: "16.0.0", react: "19.0.0" });
  mkdirSync(join(dir, "app"));
  writeFileSync(join(dir, "app", "layout.tsx"), "export default function L({ children }) { return <html><body>{children}</body></html>; }\n");
}

const scopeError = (scope: string) => json({ code: "INSUFFICIENT_SCOPE", error: `API key missing required scope(s): ${scope}` }, 403);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "userbox-sides-"));
  cwd = process.cwd();
  process.chdir(dir);
  vi.stubEnv("XDG_CONFIG_HOME", join(dir, "config"));
  saveCredentials({
    apiUrl: API,
    tenantSlug: "acme",
    tenantId: "tenant-1",
    email: "founder@example.dev",
    accessToken: "not.a-real.token",
    refreshToken: "not-a-real-refresh-token",
    accessExpiresAt: Date.now() + 600_000,
  });
  calls = [];
  steps = [];
  warnings = [];
  doc = {};
  missingScopes = new Set();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      const path = url.slice(API.length);
      if (path === "/v1/environments") return json({ environments });
      if (path === "/v1/users/me/permissions" || path.startsWith("/v1/users/me")) return json({}, 404);
      if (path.endsWith("/auth-settings") && method === "GET") return json({ allowed_redirect_domains: [], allow_self_signup: true });
      if (path.endsWith("/auth-settings") && method === "PATCH") return json({});
      if (method === "POST" && path === "/v1/api-keys") return json({ key: FAKE_KEY });
      if (path === "/.well-known/jwks.json") return json({ keys: [{}] });
      if (path === "/v1/tenants/me") return json({ id: "tenant-1", slug: "acme" });
      if (path === "/v1/access/check") return missingScopes.has("access:check") ? scopeError("access:check") : json({ allowed: false });
      if (path.startsWith("/v1/users/")) return missingScopes.has("users:read") ? scopeError("users:read") : json({ code: "NOT_FOUND", error: "not found" }, 404);
      if (path.startsWith("/v1/memberships?")) return missingScopes.has("memberships:read") ? scopeError("memberships:read") : json({ items: [], total: 0 });
      if (path.startsWith("/v1/workspaces/")) return missingScopes.has("workspaces:read") ? scopeError("workspaces:read") : json({ code: "NOT_FOUND", error: "not found" }, 404);
      throw new Error(`unexpected call ${method} ${url}`);
    }),
  );
});

afterEach(() => {
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const envFile = () => parseEnv(readFileSync(join(dir, ".env.local"), "utf8"));
const touchedRedirects = () => calls.some((c) => c.url.includes("/auth-settings"));

describe("detectProjectSide", () => {
  it("treats a Next.js app as full, a server with no UI framework as backend", () => {
    nextApp();
    expect(detectProjectSide(dir, {})).toMatchObject({ side: "full", detected: true });
    pkg({ fastify: "5.0.0", "@fastify/cors": "10.0.0" });
    expect(detectProjectSide(dir, {})).toMatchObject({ side: "backend", next: null, detected: true });
  });

  it("still refuses a UI project that is not Next.js, and names --backend-only", () => {
    pkg({ react: "19.0.0", vite: "6.0.0" });
    expect(() => detectProjectSide(dir, {})).toThrow(/not a Next.js app/);
    expect(detectProjectSide(dir, { backendOnly: true })).toMatchObject({ side: "backend", detected: false });
  });

  it("refuses both flags at once", () => {
    nextApp();
    expect(() => detectProjectSide(dir, { backendOnly: true, frontendOnly: true })).toThrow(/exclude each other/);
  });
});

describe("init on one side of a split app", () => {
  it("a Fastify API gets the key and @userbox/node only: no redirect domain, no auth files", async () => {
    pkg({ fastify: "5.0.0" });
    await init(flags, out);
    expect(doc).toMatchObject({ side: "backend", redirectDomain: null, apiKeyCreated: true });
    expect(touchedRedirects()).toBe(false);
    expect(doc.files?.written).toEqual([]);
    const env = envFile();
    expect([...env.keys()].sort()).toEqual(["USERBOX_API_KEY", "USERBOX_API_URL", "USERBOX_TENANT_ID"]);
    expect(steps).toContainEqual(expect.stringContaining("No frontend framework"));
  });

  it("--frontend-only writes no key and creates none", async () => {
    nextApp();
    await init({ ...flags, frontendOnly: true }, out);
    expect(doc).toMatchObject({ side: "frontend", redirectDomain: "localhost", apiKeyCreated: false, apiKeyScopes: null });
    expect(calls.some((c) => c.url.endsWith("/v1/api-keys"))).toBe(false);
    expect(touchedRedirects()).toBe(true);
    expect([...envFile().keys()].sort()).toEqual(["APP_ORIGIN", "NEXT_PUBLIC_USERBOX_API_URL", "NEXT_PUBLIC_USERBOX_TENANT_SLUG"]);
    expect(doc.files?.written).toContainEqual(expect.stringContaining("app/providers."));
  });

  it("--backend-only in a Next.js app skips the frontend parts", async () => {
    nextApp();
    await init({ ...flags, backendOnly: true }, out);
    expect(doc).toMatchObject({ side: "backend", redirectDomain: null, apiKeyCreated: true });
    expect(doc.files?.written).toEqual([]);
  });

  it("a full Next.js app gets both sides, as before", async () => {
    nextApp();
    await init(flags, out);
    expect(doc).toMatchObject({ side: "full", redirectDomain: "localhost", apiKeyCreated: true });
    expect([...envFile().keys()].sort()).toEqual([
      "APP_ORIGIN",
      "NEXT_PUBLIC_USERBOX_API_URL",
      "NEXT_PUBLIC_USERBOX_TENANT_SLUG",
      "USERBOX_API_KEY",
      "USERBOX_TENANT_ID",
    ]);
    expect(steps).toContainEqual(expect.stringContaining("users:read (getUser())"));
    expect(steps).toContainEqual(expect.stringContaining("cannot be changed after it is created"));
  });
});

describe("doctor: the key's scopes", () => {
  function backendProject(): void {
    pkg({ fastify: "5.0.0" });
    mkdirSync(join(dir, "node_modules", "@userbox", "node"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "@userbox", "node", "package.json"), JSON.stringify({ version: "1.0.0-alpha.3" }));
    writeFileSync(join(dir, ".gitignore"), ".env.local\n");
    writeFileSync(join(dir, ".env.local"), `USERBOX_API_URL=${API}\nUSERBOX_TENANT_ID=tenant-1\nUSERBOX_API_KEY=${FAKE_KEY}\n`);
  }

  it("lists each granted scope with the SDK method it enables, and passes a backend-only project", async () => {
    backendProject();
    const code = await doctor(flags, out);
    const scopes = doc.checks!.filter((c) => c.name.startsWith("scope "));
    expect(scopes.map((c) => [c.name, c.status])).toEqual([
      ["scope access:check", "pass"],
      ["scope users:read", "pass"],
      ["scope memberships:read", "pass"],
      ["scope workspaces:read", "pass"],
    ]);
    expect(scopes[1]!.message).toContain("getUser()");
    // No frontend checks on a backend project.
    expect(doc.checks!.some((c) => c.name === "redirect domain" || c.name === "@userbox/react")).toBe(false);
    expect(code).toBe(0);
  });

  it("warns that getUser() answers 403 without users:read, and that scopes are fixed", async () => {
    backendProject();
    missingScopes.add("users:read");
    const code = await doctor(flags, out);
    expect(doc.checks!.find((c) => c.name === "scope users:read")).toMatchObject({
      status: "warn",
      message: "missing: getUser() answers 403",
      hint: expect.stringContaining("userbox init --force"),
    });
    expect(code).toBe(0);
  });

  it("still fails without access:check", async () => {
    backendProject();
    missingScopes.add("access:check");
    expect(await doctor(flags, out)).toBe(1);
    expect(doc.checks!.find((c) => c.name === "scope access:check")).toMatchObject({ status: "fail" });
  });

  it("does not ask a --frontend-only project for a key", async () => {
    nextApp();
    writeFileSync(join(dir, ".env.local"), `NEXT_PUBLIC_USERBOX_TENANT_SLUG=acme\nNEXT_PUBLIC_USERBOX_API_URL=${API}\nAPP_ORIGIN=http://localhost:3000\n`);
    await doctor({ ...flags, frontendOnly: true }, out);
    expect(doc.checks!.find((c) => c.name === ".env.local")).toMatchObject({ status: "pass" });
    expect(doc.checks!.some((c) => c.name.startsWith("scope ") || c.name === "@userbox/node")).toBe(false);
  });

  it("points a full project missing the key at --frontend-only", async () => {
    nextApp();
    writeFileSync(join(dir, ".env.local"), `NEXT_PUBLIC_USERBOX_TENANT_SLUG=acme\nNEXT_PUBLIC_USERBOX_API_URL=${API}\nAPP_ORIGIN=http://localhost:3000\n`);
    await doctor(flags, out);
    expect(doc.checks!.find((c) => c.name === ".env.local")).toMatchObject({
      status: "fail",
      hint: expect.stringContaining("--frontend-only"),
    });
  });
});
