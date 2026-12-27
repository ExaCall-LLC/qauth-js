/**
 * What a screen is about: the organization, and the app or record where the
 * screen depends on one. Screens are keyed by it, so that another one starts
 * afresh: an open dialog, what was typed, a running change and a late answer
 * of the one before never reach it.
 */
export const scopeOf = (...parts: (string | undefined)[]): string => JSON.stringify(parts.map((p) => p ?? ""));
