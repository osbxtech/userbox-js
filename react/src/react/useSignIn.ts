import { useCallback, useContext } from "react";
import { UserboxContext } from "./context";
import { misconfigured } from "../core/errors";
import { startAuthFlow, type SignInOptions } from "./auth-flow";

export type { SignInOptions };

export function useSignIn(): { signIn: (opts?: SignInOptions) => void } {
  const ctx = useContext(UserboxContext);
  if (!ctx) {
    throw misconfigured(
      "tenantSlug",
      "useSignIn() must be called inside a <UserboxProvider>",
    );
  }

  const signIn = useCallback(
    (opts?: SignInOptions) => startAuthFlow(ctx, "/login", opts),
    [ctx],
  );

  return { signIn };
}
