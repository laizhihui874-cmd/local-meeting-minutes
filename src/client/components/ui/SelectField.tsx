import type { SelectHTMLAttributes } from "react";
import { cx } from "./utils";

export interface SelectOption {
  label: string;
  value: string;
  disabled?: boolean;
}

export interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  hint?: string;
  error?: string;
  options: SelectOption[];
  placeholder?: string;
}

export function SelectField({
  id,
  label,
  hint,
  error,
  options,
  placeholder,
  className,
  ...props
}: SelectFieldProps) {
  const selectId = id ?? props.name;
  const messageId = selectId ? `${selectId}-message` : undefined;

  return (
    <label className="ui-field" htmlFor={selectId}>
      {label ? <span className="ui-field__label">{label}</span> : null}
      <select
        aria-describedby={hint || error ? messageId : undefined}
        aria-invalid={error ? true : undefined}
        className={cx("ui-select", className)}
        id={selectId}
        {...props}
      >
        {placeholder ? (
          <option disabled value="">
            {placeholder}
          </option>
        ) : null}
        {options.map((option) => (
          <option disabled={option.disabled} key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {error ? (
        <p className="ui-field__error" id={messageId}>
          {error}
        </p>
      ) : hint ? (
        <p className="ui-field__hint" id={messageId}>
          {hint}
        </p>
      ) : null}
    </label>
  );
}
