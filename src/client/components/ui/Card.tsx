import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./utils";

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  padded?: boolean;
}

export function Card({ title, description, action, padded = true, className, children, ...props }: CardProps) {
  return (
    <section className={cx("ui-card", padded && "ui-card--padded", className)} {...props}>
      {title || description || action ? (
        <header className="ui-card__header">
          <div>
            {title ? <h2 className="ui-card__title">{title}</h2> : null}
            {description ? <p className="ui-card__description">{description}</p> : null}
          </div>
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}
