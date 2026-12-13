import { PageHeader } from '../components/PageHeader';
import { hrefFor } from '../router';

export function NotFoundPage({ path }: { path: string }) {
  return (
    <div data-testid="page-not-found">
      <PageHeader crumb heading="Page not found" lead={<>Nothing lives at <code className="st-mono">{path}</code>.</>} />
      <a className="st-btn-accent" href={hrefFor('/')} data-testid="not-found-home">
        Go to the hub
      </a>
    </div>
  );
}
