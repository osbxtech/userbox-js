---
"@userbox/cli": patch
---

The callback page that `init` writes now sends the user back to the page where sign-in started (`onSuccess={(_s, { redirectTo }) => router.replace(redirectTo)}`) instead of `/`, and `doctor` requires `@userbox/react` `1.0.0-alpha.7` or newer.
