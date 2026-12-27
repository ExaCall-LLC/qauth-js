import { forwardRef, type ComponentPropsWithoutRef, type CSSProperties, type Ref } from "react";
import { TextInput as KitInput, Textarea as KitArea } from "@isdlc.ai/ui";

/**
 * The package's text fields: the kit's, at 16px on touch devices, because iOS
 * Safari zooms into a smaller one and stays zoomed. The desktop look is the kit's.
 */
const sized = (style?: CSSProperties): CSSProperties | undefined =>
  typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches ? { ...style, fontSize: 16 } : style;

export const TextInput = forwardRef(function TextInput({ style, ...rest }: ComponentPropsWithoutRef<typeof KitInput>, ref: Ref<HTMLInputElement>) {
  return <KitInput ref={ref} {...rest} style={sized(style)} />;
});

export const Textarea = forwardRef(function Textarea({ style, ...rest }: ComponentPropsWithoutRef<typeof KitArea>, ref: Ref<HTMLTextAreaElement>) {
  return <KitArea ref={ref} {...rest} style={sized(style)} />;
});

/**
 * A list's search box is drawn by the kit inside its own pop-up (contentClassName "qauth-touch"): its size comes from a rule.
 * A constructed sheet, not a <style> element: a page with a strict Content-Security-Policy blocks those.
 */
let touched = false;
export function touchStyle(): void {
  if (touched || typeof CSSStyleSheet === "undefined" || !document.adoptedStyleSheets) return;
  touched = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("@media (pointer: coarse){.qauth-touch input{font-size:16px !important}}");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}
