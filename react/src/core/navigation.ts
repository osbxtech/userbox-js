/**
 * Replaces the current history entry (the callback page) with `path`. Its own
 * module so tests can mock it: jsdom does not navigate.
 */
export function replaceLocation(path: string): void {
  if (typeof window === "undefined") return;
  window.location.replace(path);
}
