/**
 * The pure parts of CodeStep (screens 0.29.0, qAuth EXA-1384): what a typed or pasted code is, and what
 * an answer to a check means. No rule about WHEN a code is needed lives here or anywhere in the screens:
 * the app decides that, and wraps this around the action it chose.
 */

/** What your backend answers a check with: qAuth's own answer (`codes.check` of the SDK), passed through. */
export type CodeResult = { valid: true } | { valid: false; reason: "wrong" | "too_many_tries" | "expired" | "used" | "not_found"; triesLeft?: number };

/** What the person typed, for your backend to check (with the action) and answer with a CodeResult. */
export interface CodeAttempt {
  /** The code's id (from qAuth's answer to the send). */
  id: string;
  code: string;
  /** The purpose the window was given. Your backend must use its own idea of it when it checks, never this one. */
  purpose: string;
}

/**
 * The digits of whatever was typed or pasted: Arabic-Indic (٠-٩) and Eastern Arabic-Indic (۰-۹) digits
 * become 0-9 (an Arabic keyboard types them), everything else (spaces, dashes, letters) is dropped,
 * and no more than `max` digits are kept.
 */
export function codeDigits(raw: string, max: number): string {
  let out = "";
  for (const ch of raw) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x30 && c <= 0x39) out += ch;
    else if (c >= 0x660 && c <= 0x669) out += String(c - 0x660);
    else if (c >= 0x6f0 && c <= 0x6f9) out += String(c - 0x6f0);
  }
  return out.slice(0, Math.max(1, max));
}

/** The shortest code a person can submit: no code is shorter than this. */
export const MIN_CODE_DIGITS = 4;

/** What the window does after an answer. */
export type CodeOutcome =
  | { kind: "confirmed" }
  | { kind: "retry"; tries?: number } // wrong: try again (tries: how many are left, when the answer says)
  | { kind: "newCode"; message: "tooMany" | "expired" | "gone" }; // this code is over: send a new one

export function outcomeOf(r: CodeResult): CodeOutcome {
  if (r.valid) return { kind: "confirmed" };
  switch (r.reason) {
    case "wrong":
      // no tries left is a spent code, whatever the reason says; a count that is missing is never made up
      if (r.triesLeft !== undefined && r.triesLeft <= 0) return { kind: "newCode", message: "tooMany" };
      return { kind: "retry", tries: r.triesLeft };
    case "too_many_tries":
      return { kind: "newCode", message: "tooMany" };
    case "expired":
      return { kind: "newCode", message: "expired" };
    default: // used, not_found, and any reason this version does not know
      return { kind: "newCode", message: "gone" };
  }
}
