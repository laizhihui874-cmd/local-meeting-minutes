import { cx } from "./utils";

export interface ProgressBarProps {
  value: number;
  max?: number;
  label?: string;
  showValue?: boolean;
  className?: string;
}

export function ProgressBar({ value, max = 100, label, showValue = false, className }: ProgressBarProps) {
  const safeMax = max > 0 ? max : 100;
  const ratio = Math.min(Math.max(value / safeMax, 0), 1);
  const percent = Math.round(ratio * 100);

  return (
    <div className={cx("ui-progress", className)}>
      {label || showValue ? (
        <div className="ui-progress__meta">
          {label ? <span>{label}</span> : <span />}
          {showValue ? <span>{percent}%</span> : null}
        </div>
      ) : null}
      <div
        aria-label={label}
        aria-valuemax={safeMax}
        aria-valuemin={0}
        aria-valuenow={Math.min(Math.max(value, 0), safeMax)}
        className="ui-progress__track"
        role="progressbar"
      >
        <div className="ui-progress__bar" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
