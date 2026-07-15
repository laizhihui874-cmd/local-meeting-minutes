import type { InputHTMLAttributes } from "react";
import { cx } from "./utils";

export interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
}

export function TextInput({ id, label, hint, error, className, ...props }: TextInputProps) {
  const inputId = id ?? props.name;
  const messageId = inputId ? `${inputId}-message` : undefined;

  return (
    <label className="ui-field" htmlFor={inputId}>
      {label ? <span className="ui-field__label">{label}</span> : null}
      <input
        aria-describedby={hint || error ? messageId : undefined}
        aria-invalid={error ? true : undefined}
        className={cx("ui-input", className)}
        id={inputId}
        {...props}
      />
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
