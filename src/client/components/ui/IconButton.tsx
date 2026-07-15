import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./utils";

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  icon: ReactNode;
}

export function IconButton({ label, icon, className, type = "button", ...props }: IconButtonProps) {
  return (
    <button aria-label={label} className={cx("ui-icon-button", className)} title={label} type={type} {...props}>
      {icon}
    </button>
  );
}
