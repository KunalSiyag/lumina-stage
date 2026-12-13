import { useEffect } from 'react';
import { PageHeader } from '../components/PageHeader';
import { SampleImage } from '../components/SampleImage';
import { hrefFor } from '../router';
import { assetsForConsumer } from '../samples/manifest';
import { useSamples } from '../samples/samplesStore';
import type { ToolDef } from '../tools';

/** Stand-in until a tool's own page lands: heading, honest note, and the samples it will use. */
export function ToolPlaceholder({ tool, projectId }: { tool: ToolDef; projectId?: string }) {
  const manifest = useSamples((state) => state.manifest);
  const load = useSamples((state) => state.load);
  useEffect(() => {
    void load();
  }, [load]);

  const samples = manifest && tool.consumer ? assetsForConsumer(manifest, tool.consumer) : [];

  return (
    <div data-testid={`page-${tool.slug}`}>
      <PageHeader crumb heading={tool.heading} lead={tool.summary} />
      <section className="st-panel st-pad st-placeholder" data-testid="tool-placeholder">
        <p className="st-chip amber st-chip-inline">Later milestone</p>
        <h2 className="st-h2">This tool arrives in a later milestone.</h2>
        <p className="st-text">
          It will open with the sample: {tool.sample}. The sample files are already on this site, so nothing needs a key.
        </p>
        {projectId && (
          <p className="st-text">
            Project <code className="st-mono" data-testid="tool-project-id">{projectId}</code>
          </p>
        )}
        {samples.length > 0 && (
          <ul className="st-thumb-row" data-testid="tool-samples">
            {samples.map((asset) => (
              <li key={asset.id} className="st-checker st-thumb">
                <SampleImage asset={asset} />
              </li>
            ))}
          </ul>
        )}
        <div className="st-row">
          <a className="st-btn-accent" href={hrefFor('/samples')} data-testid="tool-open-samples">
            Browse the sample library
          </a>
          <a className="st-btn" href={hrefFor('/')} data-testid="tool-back-hub">
            Back to the hub
          </a>
        </div>
      </section>
    </div>
  );
}
