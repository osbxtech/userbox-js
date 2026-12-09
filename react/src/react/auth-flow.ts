import type { ProviderContextValue } from "./context";
import {
  assertValidRedirectTo,
  assertValidReturnTo,
  buildAuthSurfaceUrl,
  toSafeRedirectPath,
} from "../core/redirect";
import { issueNonce } from "../core/state-nonce";

export type SignInOptions = {
  /**
   * Absolute URL hosted sign-in returns to: the page with `<UserboxCallback>`.
   * Same origin as the app. Default: the current page.
   */
  returnTo?: string;
  /**
   * Where `<UserboxCallback>` sends the user once sign-in completes: a path on
   * this app that starts with a single `/` (e.g. `/cart?step=2`). Default: the
   * page where sign-in started. Anything else (an absolute URL, `//host`)
   * throws a `misconfigured` error.
   */
  redirectTo?: string;
};

function currentPath(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const { origin, pathname, search, hash } = window.location;
  return toSafeRedirectPath(pathname + search + hash, origin) ?? undefined;
}

/** Shared by `useSignIn()` and `useSignUp()`. */
export function startAuthFlow(
  ctx: ProviderContextValue,
  path: "/login" | "/signup",
  opts?: SignInOptions,
): void {
  const returnTo =
    opts?.returnTo ??
    (typeof window !== "undefined" ? window.location.href : "/");
  assertValidReturnTo(returnTo);
  const redirectTo =
    opts?.redirectTo !== undefined && typeof window !== "undefined"
      ? assertValidRedirectTo(opts.redirectTo, window.location.origin)
      : currentPath();
  const { flowId, nonce } = issueNonce(redirectTo);
  const url = buildAuthSurfaceUrl({
    tenantSlug: ctx.config.tenantSlug,
    baseUrl: ctx.config.baseUrl,
    baseAuthUrl: ctx.config.baseAuthUrl,
    environment: ctx.config.environment,
    path,
    returnTo,
    state: nonce,
    flowId,
  });
  ctx.navigate(url);
}
