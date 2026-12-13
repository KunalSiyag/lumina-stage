import { hrefFor, useRoute } from '../router';
import { TOOLS, type ToolDef } from '../tools';

function NavLink({ path, label, active, testId }: { path: string; label: string; active: boolean; testId: string }) {
  return (
    <a
      className={`st-nav-link${active ? ' active' : ''}`}
      href={hrefFor(path)}
      aria-current={active ? 'page' : undefined}
      data-testid={testId}
    >
      {label}
    </a>
  );
}

function Group({ label, tools, activeSlug }: { label: string; tools: readonly ToolDef[]; activeSlug: string }) {
  return (
    <>
      <div className="st-rail-label">{label}</div>
      {tools.map((tool) => (
        <NavLink
          key={tool.slug}
          path={tool.path}
          label={tool.heading}
          active={activeSlug === tool.slug}
          testId={`nav-${tool.slug}`}
        />
      ))}
    </>
  );
}

export function Nav() {
  const route = useRoute();
  return (
    <nav className="st-rail" aria-label="Primary" data-testid="primary-nav">
      <NavLink path="/" label="Home" active={route.name === 'home'} testId="nav-home" />
      <Group label="WORKSHOP" tools={TOOLS.filter((tool) => tool.group === 'workshop')} activeSlug={route.name} />
      <Group label="EXPERIMENTS" tools={TOOLS.filter((tool) => tool.group === 'experiment')} activeSlug={route.name} />
    </nav>
  );
}
