import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./utils";

export type StatusPillTone = "neutral" | "accent" | "success" | "warning" | "danger";

export interface StatusPillProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: StatusPillTone;
  children: ReactNode;
}

export function StatusPill({ tone = "neutral", className, children, ...props }: StatusPillProps) {
  return (
    <span className={cx("ui-status-pill", `ui-status-pill--${tone}`, className)} {...props}>
      {children}
    </span>
  );
}
