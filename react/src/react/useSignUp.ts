import { useCallback, useContext } from "react";
import { UserboxContext } from "./context";
import { misconfigured } from "../core/errors";
import { startAuthFlow, type SignInOptions } from "./auth-flow";

export function useSignUp(): { signUp: (opts?: SignInOptions) => void } {
  const ctx = useContext(UserboxContext);
  if (!ctx) {
    throw misconfigured(
      "tenantSlug",
      "useSignUp() must be called inside a <UserboxProvider>",
    );
  }

  const signUp = useCallback(
    (opts?: SignInOptions) => startAuthFlow(ctx, "/signup", opts),
    [ctx],
  );

  return { signUp };
}
