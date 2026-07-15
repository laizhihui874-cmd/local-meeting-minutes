import type { ReactNode } from "react";
import { cx } from "./utils";

export interface SegmentOption<T extends string> {
  label: ReactNode;
  value: T;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  label: string;
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: SegmentedControlProps<T>) {
  return (
    <div aria-label={label} className={cx("ui-segmented", className)} role="group">
      {options.map((option) => (
        <button
          aria-pressed={option.value === value}
          className="ui-segmented__item"
          disabled={option.disabled}
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
