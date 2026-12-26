import { useReturnFocus } from "./focus.js";
import { useCallback, useRef, type ReactNode } from "react";
import { Dialog } from "@isdlc.ai/ui";
import { useScreens } from "./context.js";
import { CodeBody, type CodeStepProps } from "./CodeStep.js";

export interface CodeDialogProps extends Omit<CodeStepProps, "onCancel" | "title" | "summary"> {
  /** Whether the pop-up is showing. It sends the code each time it opens, so render it open only for an action that needs one. */
  open: boolean;
  /**
   * The pop-up is over: `"confirmed"` after your backend said valid (`onConfirmed` was called first), `"cancelled"` for
   * Cancel, Esc, the close button or a click outside. Set `open` to false here.
   */
  onClose: (why: "confirmed" | "cancelled") => void;
  /** Heading. Default "Confirm with a code". */
  title?: ReactNode;
  /** What is being confirmed, e.g. "500 SAR to Hesham". Default: the purpose. */
  summary?: ReactNode;
}

/**
 * The normal one-time-code pop-up: `CodeStep` in a modal that opens over the page, traps the focus, closes on Esc,
 * on Cancel and once your backend said the code is right. It never decides whether a code is needed: your app opens
 * it for an action its own setting says needs one. The code is never checked here: `onCode` is your call to your
 * backend, which checks it and does the action in the same request (see CodeStep).
 */
export function CodeDialog({ open, onClose, title, summary, onConfirmed, ...step }: CodeDialogProps) {
  const { t, locale } = useScreens();
  const checking = useRef(false);
  useReturnFocus(open);
  const dir = locale === "ar" ? "rtl" : "ltr";
  // the pop-up is drawn outside the screens' wrapper: its own frame (title, close button) gets the direction too
  const frame = useCallback((el: HTMLElement | null) => {
    const d = el?.closest('[role="dialog"]');
    d?.setAttribute("dir", dir);
    d?.setAttribute("lang", locale);
  }, [dir, locale]);
  const confirmed = () => {
    onConfirmed();
    onClose("confirmed");
  };
  return (
    <Dialog
      open={open}
      // while your backend is checking (and maybe acting) the pop-up stays: closing then would hide the outcome
      onOpenChange={(o) => { if (!o && !checking.current) onClose("cancelled"); }}
      title={title ?? t("codeStep.title")}
      description={summary ?? t("codeStep.for", { purpose: step.purpose })}
      closeLabel={t("codeStep.close")}
    >
      <div ref={frame} dir={dir} lang={locale}>
        <CodeBody {...step} bare onConfirmed={confirmed} onCancel={() => onClose("cancelled")} onChecking={(c) => { checking.current = c; }} />
      </div>
    </Dialog>
  );
}
