import { useMemo, useRef } from "react";
import type { UiColumn } from "@isdlc.ai/ui";

/**
 * The kit's Table draws a column's `render` as a component of its own, so a new
 * function on each render draws every cell anew: a button in a row loses the
 * keyboard focus, and a dialog or a running change in it is forgotten. This
 * keeps the functions the same; they still draw with the latest values.
 *
 * `scope` (`scopeOf`: the organization, and the app or record) is what the rows
 * belong to: when it changes every cell is drawn anew, so a dialog open in a row
 * never saves into another organization.
 */
export function useColumns<T>(columns: UiColumn<T>[], scope: string): UiColumn<T>[] {
  const latest = useRef(columns);
  latest.current = columns;
  const shape = JSON.stringify([scope, columns.map((c) => [c.field, c.header, !!c.render])]);
  return useMemo(
    () =>
      latest.current.map((c) => (c.render ? { ...c, render: (row: T) => latest.current.find((x) => x.field === c.field)?.render?.(row) } : c)),
    [shape],
  );
}
