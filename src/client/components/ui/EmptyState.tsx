import type { ReactNode } from "react";

export interface EmptyStateProps {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
}

export function EmptyState({ title, description, icon, action }: EmptyStateProps) {
  return (
    <section className="ui-empty-state">
      <div className="ui-empty-state__content">
        {icon ? <div className="ui-empty-state__icon">{icon}</div> : null}
        <h2 className="ui-empty-state__title">{title}</h2>
        {description ? <p className="ui-empty-state__description">{description}</p> : null}
        {action ? <div className="ui-empty-state__action">{action}</div> : null}
      </div>
    </section>
  );
}
