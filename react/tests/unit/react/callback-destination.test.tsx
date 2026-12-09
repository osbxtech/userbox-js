/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import * as React from "react";

vi.mock("../../../src/core/navigation", () => ({ replaceLocation: vi.fn() }));

import { replaceLocation } from "../../../src/core/navigation";
import { UserboxProvider } from "../../../src/react/UserboxProvider";
import { UserboxCallback } from "../../../src/react/UserboxCallback";
import { useSignIn } from "../../../src/react/useSignIn";
import { useSignUp } from "../../../src/react/useSignUp";
import { issueNonce, _clearAllNonces } from "../../../src/core/state-nonce";
import type { UserboxError } from "../../../src/core/errors";

const REFRESH_URL = "https://app.example.test/api/auth/refresh";

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

const ACCESS = makeJwt({ sub: "u1", tid: "t1", exp: Math.floor(Date.now() / 1000) + 900 });

function setCallbackHash(redirectTo?: string, path = "/auth/callback"): void {
  const { flowId, nonce } = issueNonce(redirectTo);
  const fragment = new URLSearchParams({
    access_token: ACCESS,
    refresh_token: "rt-from-callback",
    expires_in: "900",
    state: nonce,
    flow_id: flowId,
  }).toString();
  window.history.replaceState(null, "", `${path}#${fragment}`);
}

function mockFetch(): void {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === REFRESH_URL) {
      const body = init?.body ? (JSON.parse(String(init.body)) as { action?: string }) : {};
      if (body.action === "init") return new Response(null, { status: 204 });
      return Response.json({ signed_in: false });
    }
    return new Response(null, { status: 404 });
  });
}

function Provider({ children, tokenStorage = "cookie" }: { children: React.ReactNode; tokenStorage?: "cookie" | "memory" }): React.ReactElement {
  return (
    <UserboxProvider
      tenantSlug="acme"
      baseUrl="https://api.example.test"
      baseAuthUrl="https://acme.auth.example.test"
      tokenStorage={tokenStorage}
      refreshUrl={tokenStorage === "cookie" ? REFRESH_URL : undefined}
    >
      {children}
    </UserboxProvider>
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
  _clearAllNonces();
  vi.mocked(replaceLocation).mockClear();
  window.history.replaceState(null, "", "/");
});

describe("<UserboxCallback> destination", () => {
  it("passes the stored origin page to onSuccess", async () => {
    mockFetch();
    setCallbackHash("/gallery/42?tab=prints");
    const onSuccess = vi.fn();
    render(
      <Provider>
        <UserboxCallback onSuccess={onSuccess} />
      </Provider>,
    );
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onSuccess.mock.calls[0]![0]).toEqual({ user: expect.objectContaining({ id: "u1" }) });
    expect(onSuccess.mock.calls[0]![1]).toEqual({ redirectTo: "/gallery/42?tab=prints" });
    expect(replaceLocation).not.toHaveBeenCalled();
  });

  it("falls back to / when the stored destination is not a same-origin path", async () => {
    mockFetch();
    // A tampered sessionStorage entry: re-validated on read.
    setCallbackHash("//evil.example/steal");
    const onSuccess = vi.fn();
    render(
      <Provider>
        <UserboxCallback onSuccess={onSuccess} />
      </Provider>,
    );
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onSuccess.mock.calls[0]![1]).toEqual({ redirectTo: "/" });
  });

  it("navigates to the destination by default in cookie mode", async () => {
    mockFetch();
    setCallbackHash("/cart");
    render(
      <Provider>
        <UserboxCallback />
      </Provider>,
    );
    await waitFor(() => expect(replaceLocation).toHaveBeenCalledWith("/cart"));
  });

  it("does not navigate when sign-in started on the callback page itself", async () => {
    mockFetch();
    setCallbackHash("/auth/callback");
    const fetchSpy = vi.mocked(globalThis.fetch);
    render(
      <Provider>
        <UserboxCallback />
      </Provider>,
    );
    await waitFor(() =>
      expect(fetchSpy.mock.calls.some(([, init]) => String(init?.body).includes('"init"'))).toBe(true),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(replaceLocation).not.toHaveBeenCalled();
  });

  it("memory mode without onSuccess stays on the page and says why", async () => {
    mockFetch();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setCallbackHash("/cart");
    render(
      <Provider tokenStorage="memory">
        <UserboxCallback />
      </Provider>,
    );
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(String(warn.mock.calls[0]![0])).toContain("Pass onSuccess");
    expect(replaceLocation).not.toHaveBeenCalled();
  });
});

describe("<UserboxCallback> with nothing to complete", () => {
  it("reports a clear error through onError when the URL has no sign-in result", async () => {
    mockFetch();
    window.history.replaceState(null, "", "/auth/callback");
    const onError = vi.fn<(err: UserboxError) => void>();
    const onSuccess = vi.fn();
    render(
      <Provider>
        <UserboxCallback onSuccess={onSuccess} onError={onError} />
      </Provider>,
    );
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onError.mock.calls[0]![0]).toMatchObject({ kind: "missing_credentials" });
    expect(onError.mock.calls[0]![0].message).toMatch(/^Nothing to complete/);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("logs a warning when there is no onError", async () => {
    mockFetch();
    window.history.replaceState(null, "", "/auth/callback");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(
      <Provider>
        <UserboxCallback />
      </Provider>,
    );
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(String(warn.mock.calls[0]![0])).toContain("Nothing to complete");
  });
});

function SignInButton({ redirectTo, up }: { redirectTo?: string; up?: boolean }): React.ReactElement {
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const start = up ? signUp : signIn;
  return (
    <button
      type="button"
      onClick={() => start({ returnTo: `${window.location.origin}/auth/callback`, ...(redirectTo !== undefined ? { redirectTo } : {}) })}
    >
      go
    </button>
  );
}

function storedFlows(): Array<{ redirectTo?: string }> {
  return Object.values(JSON.parse(window.sessionStorage.getItem("ub.auth.state") ?? "{}") as Record<string, { redirectTo?: string }>);
}

describe("signIn() / signUp() store the destination", () => {
  it("stores the page where sign-in started", async () => {
    mockFetch();
    window.history.replaceState(null, "", "/gallery/7?sort=new");
    const { getByText } = render(
      <Provider>
        <SignInButton />
      </Provider>,
    );
    // jsdom does not navigate to the hosted page.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    act(() => getByText("go").click());
    expect(storedFlows()).toEqual([expect.objectContaining({ redirectTo: "/gallery/7?sort=new" })]);
  });

  it("stores an explicit redirectTo (signUp)", async () => {
    mockFetch();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { getByText } = render(
      <Provider>
        <SignInButton up redirectTo="/onboarding" />
      </Provider>,
    );
    act(() => getByText("go").click());
    expect(storedFlows()).toEqual([expect.objectContaining({ redirectTo: "/onboarding" })]);
  });

  it.each(["https://evil.example/", "//evil.example", "/\\evil.example"])(
    "refuses redirectTo %j before leaving the page",
    async (redirectTo) => {
      mockFetch();
      let caught: unknown;
      function Probe(): React.ReactElement {
        const { signIn } = useSignIn();
        return (
          <button
            type="button"
            onClick={() => {
              try {
                signIn({ redirectTo });
              } catch (e) {
                caught = e;
              }
            }}
          >
            go
          </button>
        );
      }
      const { getByText } = render(
        <Provider>
          <Probe />
        </Provider>,
      );
      act(() => getByText("go").click());
      expect(caught).toMatchObject({ kind: "misconfigured", field: "redirectTo" });
      expect(storedFlows()).toEqual([]);
    },
  );
});
