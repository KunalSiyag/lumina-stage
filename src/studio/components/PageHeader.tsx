import type { ReactNode } from 'react';
import { hrefFor } from '../router';

interface PageHeaderProps {
  heading: string;
  lead?: ReactNode;
  kicker?: string;
  /** Shows the link back to the hub home. */
  crumb?: boolean;
}

export function PageHeader({ heading, lead, kicker, crumb = false }: PageHeaderProps) {
  return (
    <header className="st-page-head">
      {crumb && (
        <a className="st-crumb" href={hrefFor('/')} data-testid="link-hub">
          ← Hub
        </a>
      )}
      {kicker && <p className="st-kicker">{kicker}</p>}
      <h1 data-testid="page-heading">{heading}</h1>
      {lead && <p className="st-lead">{lead}</p>}
    </header>
  );
}
