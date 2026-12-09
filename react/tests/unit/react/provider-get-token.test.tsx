/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { UserboxProvider } from "../../../src/react/UserboxProvider";
import { useSession } from "../../../src/react/useSession";
import type { GetToken } from "../../../src/react/context";

const REFRESH_URL = "https://app.example.test/api/auth/refresh";

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

// Fixed `exp` so the same n always gives the same token (the SDK reads
// expiry from `expires_in`, not from `exp`).
const EXP = Math.floor(Date.now() / 1000) + 3600;

function tokenFor(n: number): string {
  return makeJwt({ sub: "u1", tid: "t1", exp: EXP, n });
}

let captured: GetToken | null = null;

function Probe(): React.ReactElement {
  const r = useSession();
  captured = r.getToken;
  if (!r.isLoaded) return <p>loading</p>;
  return <p>{r.isSignedIn ? "signed-in" : "signed-out"}</p>;
}

function renderProvider(props: { onError?: () => void; onSessionExpired?: () => void } = {}): void {
  render(
    <UserboxProvider
      tenantSlug="acme"
      baseUrl="https://api.example.test"
      tokenStorage="cookie"
      refreshUrl={REFRESH_URL}
      {...props}
    >
      <Probe />
    </UserboxProvider>,
  );
}

beforeEach(() => {
  captured = null;
});

describe("signed-out visitor (cookie mode)", () => {
  it("resolves to signed out with no onError and no onSessionExpired", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ signed_in: false }));
    const onError = vi.fn();
    const onSessionExpired = vi.fn();
    renderProvider({ onError, onSessionExpired });
    await waitFor(() => expect(screen.getByText("signed-out")).toBeDefined());
    expect(onError).not.toHaveBeenCalled();
    expect(onSessionExpired).not.toHaveBeenCalled();
    await expect(captured!()).resolves.toBeNull();
  });

  it("still handles a refresh route that answers 401 (custom or older route)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ error: { code: "NO_REFRESH_COOKIE" } }, { status: 401 }),
    );
    renderProvider();
    await waitFor(() => expect(screen.getByText("signed-out")).toBeDefined());
    await expect(captured!()).resolves.toBeNull();
  });
});

describe("useSession().getToken()", () => {
  it("returns the session's token and is stable across renders", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === REFRESH_URL) return Response.json({ access_token: tokenFor(1), expires_in: 900 });
      return new Response(null, { status: 404 });
    });
    renderProvider();
    const first = captured;
    await waitFor(() => expect(screen.getByText("signed-in")).toBeDefined());
    expect(captured).toBe(first);
    await expect(captured!()).resolves.toBe(tokenFor(1));
  });

  it("called before the provider's bootstrap finishes, it shares that refresh", async () => {
    let calls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === REFRESH_URL) {
        calls += 1;
        return Response.json({ access_token: tokenFor(2), expires_in: 900 });
      }
      return new Response(null, { status: 404 });
    });
    renderProvider();
    const token = await captured!();
    expect(token).toBe(tokenFor(2));
    await waitFor(() => expect(screen.getByText("signed-in")).toBeDefined());
    expect(calls).toBe(1);
  });

  it("refreshes when the token is about to expire", async () => {
    let calls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === REFRESH_URL) {
        calls += 1;
        // The first token lives 20 s: below getToken()'s 30 s margin.
        return Response.json({ access_token: tokenFor(calls), expires_in: calls === 1 ? 20 : 900 });
      }
      return new Response(null, { status: 404 });
    });
    renderProvider();
    await waitFor(() => expect(screen.getByText("signed-in")).toBeDefined());
    await expect(captured!()).resolves.toBe(tokenFor(2));
    expect(calls).toBe(2);
  });
});
