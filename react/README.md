# @userbox/react

> **Alpha.** The API may change before 1.0.0. Install the alpha channel explicitly:
>
>     npm install @userbox/react@alpha
>
> Docs: https://docs.test.userbox.app · Source: https://github.com/osbxtech/userbox-js/tree/main/react
>
> `test` is the only live environment today: use `https://api.test.userbox.app` as `baseUrl`.

The official TypeScript/React frontend SDK for Userbox. Provides session
management, permission-gated UI hooks, and a thin Next.js App Router
integration.

> **Frontend permission checks are UI hints only.** Every destructive action
> MUST be authorised server-side. The SDK exposes no primitive that grants
> authoritative access; it surfaces what the server told it the user could
> see. Treat `usePermission` output strictly as "should I render this
> button?" — never as "is this safe to do?".

---

## Install

```bash
pnpm add @userbox/react@alpha
# Peer deps (already required by your app)
pnpm add react react-dom
# Optional: only if you use the Next.js integration
pnpm add next
```

## Quick start (React)

```tsx
import { UserboxProvider, useSession, usePermission } from "@userbox/react";

function App() {
  return (
    <UserboxProvider
      tenantSlug="acme"
      baseUrl="https://api.test.userbox.app"
      tokenStorage="cookie"  // recommended; see decision matrix below
      refreshUrl="/api/auth/refresh"  // your tenant backend proxy
    >
      <Dashboard />
    </UserboxProvider>
  );
}

function Dashboard() {
  const session = useSession();
  if (!session.isLoaded) return <p>Loading…</p>;
  if (!session.isSignedIn) return <SignInButton />;
  return <SignedInDashboard userId={session.user.id} />;
}

function DeleteButton({ workspaceId }: { workspaceId: string }) {
  const { allowed, isLoaded } = usePermission(workspaceId, "items.delete");
  if (!isLoaded) return null;          // fail-closed
  if (!allowed) return null;            // hide — but the API still enforces
  return <button onClick={...}>Delete</button>;
}
```

## Calling your own API: `getToken()`

A frontend that calls a separate API (for example a Fastify server that
authorizes with `@userbox/node` `verifyRequest()`) sends the access token as a
Bearer token. Get it from `useSession().getToken()` right before each call:

```tsx
import { useSession } from "@userbox/react";

function Orders() {
  const { getToken } = useSession();

  async function load() {
    const token = await getToken();
    if (!token) return; // signed out
    const res = await fetch("https://api.example.com/orders", {
      headers: { Authorization: `Bearer ${token}` },
    });
    // On a 401 from your API, retry once with: await getToken({ forceRefresh: true })
  }
  // …
}
```

`getToken()` resolves to a token that is valid for at least 30 more seconds:
it refreshes first when the token is expired or about to expire, and
concurrent calls share one refresh. It resolves to `null` when the user is
signed out. The function is stable across renders, so it can go in effect
dependencies. `useAccessToken()` still returns the current token synchronously,
without refreshing it.

## Storage-strategy decision matrix

| Strategy | Where refresh token lives | Requires tenant backend? | Survives hard refresh? | Recommended for |
|---|---|---|---|---|
| `cookie` (default-ish) | httpOnly cookie set by your tenant backend | Yes — a `refreshUrl` proxy | ✅ | Full-stack apps with Next.js / Express / Django |
| `memory` | JS closure (`MemoryStore`) | No | ❌ | Pure SPAs with no backend; demo/dogfood |

**Pick `cookie` unless you literally have no server.** The memory strategy
trades survival across reloads for zero-backend deploys.

**Configuration consistency — do not mix:**
- Under `tokenStorage: "memory"`, do NOT install `userboxMiddleware`. The
  middleware looks for a refresh cookie, finds none, and warns.
- Under `tokenStorage: "cookie"` in Next.js, the middleware is REQUIRED for
  Server Components to see a signed-in session.

## Quick start (Next.js App Router)

Supports Next.js 14, 15 and 16.

### The refresh route (cookie mode)

With `tokenStorage="cookie"`, the provider and `<UserboxCallback>` call your
app's refresh route (`refreshUrl`, default `/api/auth/refresh`). The SDK ships
it:

```ts
// app/api/auth/refresh/route.ts
import { createRefreshHandler } from "@userbox/react/nextjs";

export const { POST } = createRefreshHandler();
```

It reads `NEXT_PUBLIC_USERBOX_API_URL`, `NEXT_PUBLIC_USERBOX_TENANT_SLUG` and
`APP_ORIGIN` (your app's origin, e.g. `http://localhost:3000`), or the
`apiUrl`, `tenantSlug` and `appOrigin` options. A missing value answers
500 `CONFIG_ERROR` at request time (and logs which one), so `next build` does
not need them.

What it does:

- **CSRF guards first**: a request that is not `Content-Type: application/json`
  gets 415; a request whose `Origin` header is present and is not `appOrigin`
  gets 403. Nothing else runs.
- `{ action: "init", refresh_token }` (from `<UserboxCallback>`): stores the
  refresh token in the `ub_refresh` cookie: `HttpOnly; SameSite=Strict;
  Path=/api/auth; Max-Age=604800`, plus `Secure` when `appOrigin` is `https:`.
- `{}`: exchanges the cookie at `POST /v1/auth/refresh`, stores the rotated
  refresh token (they are single-use) and returns only
  `{ access_token, expires_in }`. No cookie (a signed-out visitor) → 200
  `{ signed_in: false }`, which the provider reads as signed out, so the browser
  console shows no 401 (before `1.0.0-alpha.7`: 401 `NO_REFRESH_COOKIE`). A token
  Userbox rejects clears the cookie (401 `REFRESH_REJECTED`); a network or
  5xx error keeps it (502 `UPSTREAM_UNAVAILABLE`).
- `{ action: "logout" }`: revokes the refresh token upstream with the caller's
  Bearer token (best effort) and clears the cookie.

The refresh token never reaches the browser and is never logged. Options:
`cookieName`, `cookiePath` (must contain the route) and `cookieMaxAge`.

Authorize API routes with [`@userbox/node`](https://www.npmjs.com/package/@userbox/node)
`verifyRequest()` and `can()`.

### Server Components: `userboxMiddleware` (optional)

Next 16 calls the middleware file `proxy.ts`
(export `proxy`); Next 14 and 15 call it `middleware.ts` (export `middleware`).
`userboxMiddleware()` works unchanged under both, on the Edge and Node runtimes.

```ts
// proxy.ts (Next 16), next to app/ (project root, or src/). On Next 14/15: middleware.ts, export `middleware`
import { userboxMiddleware } from "@userbox/react/nextjs";

export const proxy = userboxMiddleware({
  tenantSlug: "acme",
  baseUrl: "https://api.test.userbox.app",
});

export const config = {
  // Every page that calls getUnverifiedSession(). Leave out API routes,
  // including your refresh route, and static assets.
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
```

```tsx
// app/dashboard/page.tsx — Server Component
import { Suspense } from "react";
import { getUnverifiedSession } from "@userbox/react/nextjs";

export default function Page() {
  // getUnverifiedSession() reads request headers. With `cacheComponents: true`
  // (the create-next-app default on Next 16) that must happen inside <Suspense>.
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Greeting />
    </Suspense>
  );
}

async function Greeting() {
  const session = await getUnverifiedSession();
  if (!session) return <SignInLink />;
  return <h1>Hello {session.user.id}</h1>;
}
```

The middleware refreshes the session from the `ub_refresh` cookie and forwards
the new access token to Server Components in the `x-userbox-access-token`
request header. It **always deletes that header from the incoming request
first**, so a client cannot inject a token: the header is present only when this
request's refresh succeeded.

⚠️ **`getUnverifiedSession()` does not verify the token.** It decodes the claims
of the token the middleware forwarded. Use it to render UI on routes the
middleware matches. On a route outside the `matcher`, the header comes straight
from the client. **Never authorize with it.** Authorization happens on your
server with [`@userbox/node`](https://www.npmjs.com/package/@userbox/node):
`verifyRequest(req)` verifies the `Authorization: Bearer` token (RS256 against
the Userbox JWKS, tenant bound by `tid`) and `can()` checks the permission.

⚠️ **`ServerSession` carries the bearer `accessToken`.** Do NOT pass the
returned `session` as a prop to a Client Component — Next.js will serialise
the token into the client bundle. Pass `session.user` instead.

## API surface

The exported TypeScript types are the authoritative reference. Quick
reference:

- `<UserboxProvider>` — mount once at the root; configures the SDK.
- `useSession()` — discriminated union; `{ isLoaded, isSignedIn, user }`, plus
  `getToken()` (see above).
- `usePermissions(workspaceId)` — `ReadonlySet<string>`, one fetch per workspace.
- `usePermission(workspaceId, key)` — synchronous boolean derivation. **UI hints only.**
- `useSignIn() / useSignUp()` — navigate to the hosted auth surface.
  Options: `returnTo` (absolute URL of the page with `<UserboxCallback>`,
  default the current page) and `redirectTo` (where to go once signed in: a
  path on this app such as `/cart?step=2`, default the page where sign-in
  started). `redirectTo` must start with a single `/`; anything else (an
  absolute URL, `//host`) throws `misconfigured("redirectTo")`, so it cannot
  send users off your app.
- `useSignOut()` — clears in-memory state + calls `/v1/auth/logout`.
- `<UserboxCallback>` — consumes credentials from the URL fragment. With
  `tokenStorage="cookie"`, `onSuccess` fires only after the tenant backend has
  set the refresh cookie (the `init` request); if that request fails, `onError`
  fires instead. `onSuccess(session, { redirectTo })` receives the page to
  return to (see `useSignIn()`); navigate there with your router. Without
  `onSuccess`, cookie mode navigates to `redirectTo` itself; memory mode stays
  put, because a full page load would drop the in-memory session. Reached with
  nothing to complete (no sign-in result in the URL), it reports a
  `missing_credentials` error starting with "Nothing to complete" through
  `onError`; without `onError`, errors are logged with `console.warn`.

  ```tsx
  // app/auth/callback/page.tsx
  "use client";
  import { useRouter } from "next/navigation";
  import { UserboxCallback } from "@userbox/react";

  export default function Callback() {
    const router = useRouter();
    return (
      <UserboxCallback
        onSuccess={(_session, { redirectTo }) => router.replace(redirectTo)}
        onError={(err) => console.error(err.message)}
      />
    );
  }
  ```
- `createRefreshHandler(config?)` from `@userbox/react/nextjs` — the cookie-mode
  refresh route: `export const { POST } = createRefreshHandler();`.
- `userboxMiddleware(config)` + `getUnverifiedSession()` from `@userbox/react/nextjs`
  (`getSession()` was renamed in `1.0.0-alpha.2`; it never verified the token).

## Auth-surface assumptions

Sign-in/sign-up navigation defaults to `https://{slug}.auth.<parent of baseUrl's host>/{login,signup}?return_to=<url>&state=<nonce>&flow_id=<flow>`
(with `baseUrl: "https://api.test.userbox.app"`: `https://{slug}.auth.test.userbox.app`).

- Override the host with the `baseAuthUrl` provider prop for local dev (e.g.
  `http://acme.userbox.localhost:3000`).
- `environment` (optional provider prop): the slug of the tenant environment
  this app signs in against, for example `environment="development"` on a
  developer machine. It is added as `&environment=<slug>`, and hosted sign-in
  then checks `return_to` against **that** environment's allowed redirect
  domains instead of the default environment's. This keeps `localhost` out of
  production's list. Sign-in, users and tokens stay tenant-wide. Omitted or
  empty means the default environment; an unknown slug falls back to it. Needs
  a Userbox platform with environment-aware redirects (feature 060); an older
  platform ignores the parameter.
- `return_to` is validated to be same-origin with the calling app **on the
  client**. Defence-in-depth: the auth surface itself MUST also allowlist
  return URLs server-side before redirecting. The SDK's check is a UX
  safeguard, not the authoritative boundary.

## Known limitations

- **Refresh-token rotation race on crash**: if the browser
  crashes between the refresh server having rotated the token and the SDK
  receiving the response, the in-memory rotated token is lost. The user
  needs to sign in again. The window is small but real.
- **External-tenant `<UserboxCallback>`** depends on the auth surface
  emitting credentials via URL fragment to external return URLs — a
  prerequisite tracked separately (see plan Complexity Tracking). The
  parser in this package is built against the future contract; same-origin
  `*.userbox.app` flows work today.
- **The middleware refreshes on every matched request.** Each refresh rotates
  the single-use refresh token, so concurrent matched requests (for example
  link prefetches) can race. Keep the `matcher` to pages that need a server
  session.
- **No `<UserboxGate>` declarative wrapper.** Use `usePermission` directly.
- **No Vue / Svelte adapters in V1.** `core/` is framework-agnostic and
  could host them later (no commitment).
- **API slug regex parity**: the SDK rejects 1-2 char slugs
  that the API accepts; this is the safe direction (SDK stricter) but a
  consumer using a single-char slug will see `misconfigured` errors.

## Versioning

Strict semver post-GA. See `CHANGELOG.md`. The shapes documented in the
contract are the public surface; any breaking change is a major release.

## Security

See [`SECURITY.md`](./SECURITY.md) for the security model, threat coverage,
and the responsible-disclosure email.
