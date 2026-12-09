import { useContext, useEffect, useRef } from "react";
import * as React from "react";
import { UserboxContext, type PublicSession } from "./context";
import { authFailed, missingCredentials, type UserboxError } from "../core/errors";
import { decodeJwtClaims } from "../core/token";
import { consumeFlow } from "../core/state-nonce";
import { request } from "../core/http";
import { toSafeRedirectPath } from "../core/redirect";
import { replaceLocation } from "../core/navigation";
import type { Session } from "../core/refresh-engine";

export type CallbackSuccess = {
  /**
   * The same-origin path to send the user to: the page where sign-in started,
   * or the `redirectTo` passed to `signIn()` / `signUp()`. `/` when unknown.
   * Always a relative path starting with a single `/`.
   */
  redirectTo: string;
};

export type UserboxCallbackProps = {
  /**
   * Called once the session is ready (in cookie mode, after the refresh
   * cookie is set). Navigate to `redirectTo` with your router. Without
   * `onSuccess`, cookie mode navigates there itself; memory mode stays on the
   * page, because a full page load would drop the in-memory session.
   */
  onSuccess?: (session: PublicSession, result: CallbackSuccess) => void;
  /**
   * Called when there is nothing to complete or sign-in failed. Without
   * `onError`, the error is logged with `console.warn`.
   */
  onError?: (err: UserboxError) => void;
};

const NOTHING_TO_COMPLETE =
  "Nothing to complete: this page has no sign-in result in its URL. " +
  "<UserboxCallback> completes a sign-in that hosted sign-in redirected here; " +
  "start one with signIn() or signUp().";

function parseHash(hash: string): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return out;
  for (const piece of raw.split("&")) {
    const [k, v] = piece.split("=");
    if (!k) continue;
    out[decodeURIComponent(k)] = v ? decodeURIComponent(v) : "";
  }
  return out;
}

export const UserboxCallback: React.FC<UserboxCallbackProps> = ({
  onSuccess,
  onError,
}) => {
  const ctx = useContext(UserboxContext);
  const ranRef = useRef(false);

  useEffect(() => {
    if (ranRef.current) return;
    ranRef.current = true;
    if (!ctx) return;
    if (typeof window === "undefined") return;

    const report = (err: UserboxError): void => {
      if (onError) onError(err);
      else console.warn(`[@userbox/react] <UserboxCallback>: ${err.message}`);
    };

    const hash = window.location.hash;
    const params = parseHash(hash);

    if (!hash || Object.keys(params).length === 0) {
      // Opened directly, reloaded after a sign-in, or hosted sign-in did not
      // redirect here: say so instead of leaving the page idle.
      report(missingCredentials(NOTHING_TO_COMPLETE));
      return;
    }

    // Strip the fragment BEFORE invoking onSuccess so the next render sees a
    // clean URL.
    const stripFragment = (): void => {
      const { pathname, search } = window.location;
      try {
        window.history.replaceState(null, "", pathname + search);
      } catch {
        // ignore
      }
    };

    if (params.error) {
      stripFragment();
      const err = authFailed(
        params.error_description || params.error,
        400,
        params.error,
      );
      report(err);
      return;
    }

    const accessToken = params.access_token;
    const refreshToken = params.refresh_token;
    const expiresIn = Number.parseInt(params.expires_in ?? "0", 10);
    const refreshExpiresIn = Number.parseInt(
      params.refresh_expires_in ?? params.expires_in ?? "0",
      10,
    );
    const state = params.state;
    const flowId = params.flow_id;

    if (!accessToken || !refreshToken || !expiresIn) {
      report(missingCredentials("Callback URL missing access_token / refresh_token / expires_in"));
      return;
    }

    if (!flowId || !state) {
      stripFragment();
      report(authFailed("Callback URL missing state/flow_id", 400, "STATE_MISSING"));
      return;
    }

    const flow = consumeFlow(flowId);
    if (flow === null || flow.nonce !== state) {
      stripFragment();
      report(authFailed("Callback state mismatch — possible CSRF", 400, "STATE_MISMATCH"));
      return;
    }

    let claims;
    try {
      claims = decodeJwtClaims(accessToken);
    } catch (e) {
      stripFragment();
      report(e as UserboxError);
      return;
    }

    const session: Session = {
      accessToken,
      accessTokenExpiresAt: Date.now() + expiresIn * 1000,
      refreshExpiresAt: Date.now() + refreshExpiresIn * 1000,
      user: {
        id: claims.sub,
        tenantId: claims.tid,
        email: null,
        fullName: null,
      },
    };

    ctx.adoptCallbackSession(session, refreshToken);
    stripFragment();

    const { origin, pathname, search } = window.location;
    const redirectTo = toSafeRedirectPath(flow.redirectTo, origin) ?? "/";
    const finish = (): void => {
      if (onSuccess) {
        onSuccess({ user: session.user }, { redirectTo });
        return;
      }
      // Already there (sign-in started on this page): nothing to do.
      if (redirectTo === pathname + search) return;
      if (ctx.config.tokenStorage === "cookie") {
        replaceLocation(redirectTo);
      } else {
        console.warn(
          "[@userbox/react] <UserboxCallback>: signed in. Pass onSuccess and navigate to " +
            "its redirectTo with your router: in memory mode a full page load would sign the user out.",
        );
      }
    };

    if (ctx.config.tokenStorage !== "cookie") {
      finish();
      return;
    }

    // Cookie storage: hand the refresh token to the tenant backend, which sets
    // the httpOnly cookie. Wait for it before onSuccess, so that a navigation
    // in onSuccess (and the refresh that follows it) happens after the cookie
    // exists. On failure, report through onError instead.
    const config = ctx.config;
    void (async () => {
      const res = await request<unknown>({
        url: config.refreshUrl,
        method: "POST",
        tenantSlug: config.tenantSlug,
        body: { action: "init", refresh_token: refreshToken },
        credentials: "include",
        errorKind: "auth",
      });
      if (!res.ok) {
        report(res.error);
        return;
      }
      finish();
    })();
  }, [ctx, onError, onSuccess]);

  return null;
};
