"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type * as Y from "yjs";
import { applyLocalEdit, transformIndex } from "@/lib/board/text-diff";

const LOCAL = Symbol("collab-text-local");

type Props = {
  ytext: Y.Text;
  label: string;
  maxLength: number;
  multiline?: boolean;
  readOnly?: boolean;
  className?: string;
  placeholder?: string;
  onFocus?: () => void;
  onBlur?: () => void;
  autoFocus?: boolean;
};

/**
 * A plain input bound to a Y.Text. Mount it with `key` set to the text's
 * identity so the initial value is always the right one.
 */
export function CollabText({ ytext, label, maxLength, multiline, readOnly, className, placeholder, onFocus, onBlur, autoFocus }: Props) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [value, setValue] = useState(() => ytext.toString());

  useEffect(() => {
    const observer = (event: Y.YTextEvent, tr: Y.Transaction) => {
      const next = ytext.toString();
      const el = ref.current;
      if (tr.origin === LOCAL || !el || document.activeElement !== el) {
        setValue(next);
        return;
      }
      // Someone else typed while we are editing: keep our caret where it was.
      // Render and restore the caret synchronously. Deferring either lets the
      // next keystroke land at the end of the field, or be diffed against
      // stale text and undo the remote edit.
      const delta = event.delta as Array<{ retain?: number; insert?: unknown; delete?: number }>;
      const start = transformIndex(el.selectionStart ?? 0, delta);
      const end = transformIndex(el.selectionEnd ?? 0, delta);
      flushSync(() => setValue(next));
      el.setSelectionRange(start, end);
    };
    ytext.observe(observer);
    return () => ytext.unobserve(observer);
  }, [ytext]);

  const common = {
    ref,
    value,
    readOnly,
    placeholder,
    maxLength,
    autoFocus,
    "aria-label": label,
    className,
    onFocus,
    onBlur,
    onChange: (e: { target: { value: string } }) => {
      if (readOnly) return;
      applyLocalEdit(ytext, e.target.value, maxLength, LOCAL);
      setValue(ytext.toString());
    },
  };

  if (multiline) return <textarea {...common} rows={6} />;
  return (
    <input
      {...common}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}
