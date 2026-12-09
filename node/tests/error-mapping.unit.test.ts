import { afterEach, describe, expect, it, vi } from "vitest";
import { UserboxClient } from "../src/client";
import {
  UserboxAuthError,
  UserboxConflictError,
  UserboxError,
  UserboxNetworkError,
  UserboxNotFoundError,
  UserboxRateLimitError,
  UserboxServerError,
  UserboxValidationError,
} from "../src/errors";

interface RawClient {
  _request: <T>(args: { method: string; path: string; body?: unknown }) => Promise<T>;
}

function makeClient(): RawClient {
  return new UserboxClient({
    apiKey: "fake_api_key_for_xx",
    tenantId: "tenant-1",
  }) as unknown as RawClient;
}

describe("request — happy path", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns the parsed 2xx JSON body verbatim", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ allowed: true, extra: "x" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = makeClient();
    const body = await client._request<{ allowed: boolean; extra: string }>({ method: "GET", path: "/v1/x" });
    expect(body).toEqual({ allowed: true, extra: "x" });
  });

  it("resolves to undefined on 204 No Content", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    const client = makeClient();
    const body = await client._request({ method: "DELETE", path: "/v1/x" });
    expect(body).toBeUndefined();
  });
});

describe("request — error mapping", () => {
  afterEach(() => vi.restoreAllMocks());

  it("forwards platform {code, error} body verbatim on 4xx", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: "INSUFFICIENT_SCOPE", error: "API key lacks workspaces:read" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = makeClient();
    await expect(client._request({ method: "GET", path: "/v1/workspaces/x" })).rejects.toMatchObject({
      name: "UserboxAuthError",
      status: 403,
      code: "INSUFFICIENT_SCOPE",
      message: "API key lacks workspaces:read",
    });
  });

  it("supports the alternate {code, message} body shape", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: "VALIDATION_ERROR", message: "bad input" }), {
        status: 422,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = makeClient();
    await expect(client._request({ method: "GET", path: "/v1/x" })).rejects.toMatchObject({
      status: 422,
      code: "VALIDATION_ERROR",
      message: "bad input",
    });
  });

  it("uses UNKNOWN_ERROR for an HTML error page", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html><body>502 Bad Gateway</body></html>", {
        status: 502,
        statusText: "Bad Gateway",
        headers: { "content-type": "text/html" },
      }),
    );
    const client = makeClient();
    await expect(client._request({ method: "GET", path: "/v1/x" })).rejects.toMatchObject({
      status: 502,
      code: "UNKNOWN_ERROR",
      message: "HTTP 502 Bad Gateway",
    });
  });

  it("uses UNKNOWN_ERROR for an empty body", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("", { status: 500, statusText: "Internal Server Error" }),
    );
    const client = makeClient();
    await expect(client._request({ method: "GET", path: "/v1/x" })).rejects.toMatchObject({
      status: 500,
      code: "UNKNOWN_ERROR",
    });
  });

  it("uses UNKNOWN_ERROR when JSON parses but lacks code/error fields", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ detail: "missing" }), {
        status: 400,
        statusText: "Bad Request",
        headers: { "content-type": "application/json" },
      }),
    );
    const client = makeClient();
    const err = await client._request({ method: "GET", path: "/v1/x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserboxError);
    expect((err as UserboxError).status).toBe(400);
    expect((err as UserboxError).code).toBe("UNKNOWN_ERROR");
  });

  it("uses NETWORK_ERROR with status 0 when fetch rejects", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNREFUSED 127.0.0.1:443"));
    const client = makeClient();
    await expect(client._request({ method: "GET", path: "/v1/x" })).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
      message: "ECONNREFUSED 127.0.0.1:443",
    });
  });

  it("uses NETWORK_ERROR when fetch rejects with a non-Error value", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue("connection reset");
    const client = makeClient();
    const err = await client._request({ method: "GET", path: "/v1/x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserboxError);
    expect((err as UserboxError).status).toBe(0);
    expect((err as UserboxError).code).toBe("NETWORK_ERROR");
  });

  it("returns UNKNOWN_ERROR if 2xx body fails to parse as JSON", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<not json>", {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "text/html" },
      }),
    );
    const client = makeClient();
    await expect(client._request({ method: "GET", path: "/v1/x" })).rejects.toMatchObject({
      status: 200,
      code: "UNKNOWN_ERROR",
    });
  });

  it("thrown errors are instances of UserboxError (not plain Error)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: "NOT_FOUND", error: "missing" }), { status: 404 }),
    );
    const client = makeClient();
    const err = await client._request({ method: "GET", path: "/v1/x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserboxNotFoundError);
    expect(err).toBeInstanceOf(UserboxError);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe("UserboxNotFoundError");
  });

  it.each([
    [401, UserboxAuthError],
    [403, UserboxAuthError],
    [404, UserboxNotFoundError],
    [409, UserboxConflictError],
    [429, UserboxRateLimitError],
    [500, UserboxServerError],
    [503, UserboxServerError],
  ])("maps HTTP %i to its taxonomy class", async (status, cls) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: "X", error: "x" }), { status }),
    );
    const err = await makeClient()._request({ method: "GET", path: "/v1/x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(cls);
    expect((err as Error).name).toBe(cls.name);
  });

  it.each([400])("keeps HTTP %i a plain UserboxError", async (status) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: "VALIDATION_ERROR", error: "bad" }), { status }),
    );
    const err = await makeClient()._request({ method: "GET", path: "/v1/x" }).catch((e: unknown) => e);
    expect((err as Error).constructor).toBe(UserboxError);
  });

  it("maps a rejected fetch to UserboxNetworkError", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    const err = await makeClient()._request({ method: "GET", path: "/v1/x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserboxNetworkError);
    expect(err).toMatchObject({ status: 0, code: "NETWORK_ERROR" });
  });
});

describe("request — 422 validation detail", () => {
  afterEach(() => vi.restoreAllMocks());

  function reply(body: unknown): void {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(body), { status: 422, headers: { "content-type": "application/json" } }),
    );
  }

  it("names the invalid fields of a schema-validation 422 (FastAPI `detail`)", async () => {
    reply({
      detail: [
        { loc: ["body", "owner_user_id"], msg: "Field required", type: "missing", input: { name: "x" } },
        { loc: ["body", "name"], msg: "String should have at most 120 characters", type: "string_too_long", input: "secret-ish input" },
      ],
    });
    const err = await makeClient()._request({ method: "POST", path: "/v1/workspaces", body: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserboxValidationError);
    expect(err).toBeInstanceOf(UserboxError);
    expect(err).toMatchObject({
      name: "UserboxValidationError",
      status: 422,
      code: "VALIDATION_ERROR",
      message: "Invalid request: owner_user_id: Field required; name: String should have at most 120 characters",
      fields: ["owner_user_id", "name"],
      issues: [
        { field: "owner_user_id", message: "Field required", type: "missing" },
        { field: "name", message: "String should have at most 120 characters", type: "string_too_long" },
      ],
    });
    // The rejected input is never copied into the error.
    expect(JSON.stringify(err)).not.toContain("secret-ish input");
    expect((err as Error).message).not.toContain("secret-ish input");
  });

  it("joins nested locations and drops the request location", async () => {
    reply({ detail: [{ loc: ["query", "items", 0, "key"], msg: "bad", type: "value_error" }, { loc: ["body"], msg: "JSON decode error", type: "json_invalid" }] });
    const err = (await makeClient()._request({ method: "GET", path: "/v1/x" }).catch((e: unknown) => e)) as UserboxValidationError;
    expect(err.fields).toEqual(["items.0.key"]);
    expect(err.message).toBe("Invalid request: items.0.key: bad; JSON decode error");
  });

  it("keeps the API's code and message and reads `field` from a `{code, error, field}` 422", async () => {
    reply({ code: "INVALID_LOGO_URL", error: "logo_url must be an HTTPS URL", field: "logo_url" });
    const err = await makeClient()._request({ method: "PATCH", path: "/v1/x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserboxValidationError);
    expect(err).toMatchObject({
      status: 422,
      code: "INVALID_LOGO_URL",
      message: "logo_url must be an HTTPS URL",
      fields: ["logo_url"],
      issues: [{ field: "logo_url", message: "logo_url must be an HTTPS URL" }],
    });
  });

  it("keeps a `{code, error}` 422 without a field, with no fields", async () => {
    reply({ code: "WORKSPACE_LOCALITY_MISMATCH", error: "the workspace is in another environment" });
    const err = await makeClient()._request({ method: "POST", path: "/v1/x" }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "WORKSPACE_LOCALITY_MISMATCH", message: "the workspace is in another environment", fields: [], issues: [] });
  });

  it("uses a string `detail` as the message", async () => {
    reply({ detail: "user_id and workspace_id are required" });
    const err = await makeClient()._request({ method: "GET", path: "/v1/x" }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "VALIDATION_ERROR", message: "user_id and workspace_id are required", fields: [] });
  });

  it("caps the message at five issues", async () => {
    reply({ detail: Array.from({ length: 7 }, (_, i) => ({ loc: ["body", `f${i}`], msg: "bad", type: "x" })) });
    const err = (await makeClient()._request({ method: "POST", path: "/v1/x" }).catch((e: unknown) => e)) as UserboxValidationError;
    expect(err.message).toBe("Invalid request: f0: bad; f1: bad; f2: bad; f3: bad; f4: bad (and 2 more)");
    expect(err.fields).toHaveLength(7);
  });

  it("still maps an unreadable 422 body to a UserboxValidationError", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 422, statusText: "Unprocessable Entity" }));
    const err = await makeClient()._request({ method: "POST", path: "/v1/x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserboxValidationError);
    expect(err).toMatchObject({ status: 422, code: "VALIDATION_ERROR", message: "HTTP 422 Unprocessable Entity", fields: [] });
  });

  it("surfaces the field from createWorkspace()", async () => {
    reply({ detail: [{ loc: ["body", "owner", "role"], msg: "Field required", type: "missing" }] });
    const client = new UserboxClient({ apiKey: "fake_api_key_for_xx", tenantId: "tenant-1" });
    const err = await client
      .createWorkspace({ name: "Atelier", ownerUserId: "u1" } as Parameters<UserboxClient["createWorkspace"]>[0])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserboxValidationError);
    expect((err as UserboxValidationError).fields).toEqual(["owner.role"]);
  });
});
