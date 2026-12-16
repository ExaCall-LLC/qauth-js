import { useRef, useState } from "react";
import { Button } from "@isdlc.ai/ui";
import { useScreens } from "./context.js";

const hidden = { position: "absolute", width: 1, height: 1, margin: -1, padding: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 } as const;

/** A Copy button for a value people must copy (an id, an address, a DNS target): "Copied" shows on the button and is said to screen readers. */
export function CopyButton({ value }: { value: string }) {
  const { t } = useScreens();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      /* the value stays visible to copy by hand */
    }
  };
  return (
    <>
      <Button onClick={() => void copy()} disabled={!value} style={{ whiteSpace: "nowrap" }}>{copied ? t("om.id.copied") : t("om.id.copy")}</Button>
      <span role="status" aria-live="polite" style={hidden}>{copied ? t("om.id.copied") : ""}</span>
    </>
  );
}

/** A value to copy: left-to-right, selectable, with its Copy button. */
export function Copyable({ value }: { value: string }) {
  return (
    <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap", minWidth: 0 }}>
      <code dir="ltr" style={{ overflowWrap: "anywhere", userSelect: "all" }}>{value}</code>
      <CopyButton value={value} />
    </span>
  );
}
