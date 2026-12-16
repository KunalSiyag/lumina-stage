import type { ReactElement } from 'react';
import type { RouteInfo } from '../router';
import { toolBySlug } from '../tools';
import { ArenaPage } from './Arena';
import { HomePage } from './Home';
import { LibraryPage } from './Library';
import { NotFoundPage } from './NotFound';
import { ParallaxPage } from './Parallax';
import { PhotoPage } from './Photo';
import { RelightPage } from './Relight';
import { SamplesPage } from './Samples';
import { SpriteWizardPage } from './SpriteWizard';
import { TilesPage } from './Tiles';
import { ToolPlaceholder } from './ToolPlaceholder';
import { TurnaroundPage } from './Turnaround';

/** One place that maps a route to its page. A tool's own page replaces its placeholder here. */
export function pageFor(route: RouteInfo): ReactElement {
  if (route.name === 'home') return <HomePage />;
  if (route.name === 'samples') return <SamplesPage />;
  if (route.name === 'library') return <LibraryPage />;
  if (route.name === 'relight') return <RelightPage />;
  if (route.name === 'arena') return <ArenaPage />;
  if (route.name === 'turnaround') return <TurnaroundPage />;
  if (route.name === 'tiles') return <TilesPage />;
  if (route.name === 'parallax') return <ParallaxPage />;
  if (route.name === 'photo') return <PhotoPage />;
  if (route.name === 'sprites') return <SpriteWizardPage projectId={route.params.projectId} />;
  if (route.name === 'not-found') return <NotFoundPage path={route.path} />;
  const tool = toolBySlug(route.name);
  if (!tool) return <NotFoundPage path={route.path} />;
  return <ToolPlaceholder tool={tool} projectId={route.params.projectId} />;
}

export function headingFor(route: RouteInfo): string {
  if (route.name === 'home') return 'Sprite Studio';
  if (route.name === 'not-found') return 'Page not found';
  return toolBySlug(route.name)?.heading ?? 'Sprite Studio';
}
