import { useEffect } from 'react';
import { PageHeader } from '../components/PageHeader';
import { SampleProjectPanel } from '../components/SampleProjectPanel';
import { SampleImage } from '../components/SampleImage';
import { hrefFor } from '../router';
import { manifestConsumers, sampleUrl, type SampleAsset } from '../samples/manifest';
import { SAMPLE_PROJECT_CONSUMERS } from '../samples/sampleProject';
import { useSamples, visibleAssets } from '../samples/samplesStore';
import { consumerLabel, consumerPath } from '../tools';

function Preview({ asset }: { asset: SampleAsset }) {
  const manifest = useSamples((state) => state.manifest);
  const provenance = manifest?.provenance;
  return (
    <aside className="st-panel st-preview" data-testid="sample-preview" data-sample-id={asset.id} aria-label="Sample preview">
      <div className="st-checker st-preview-frame">
        <SampleImage asset={asset} testId="sample-preview-image" />
      </div>
      <h2 className="st-h2" data-testid="sample-preview-name">
        {asset.name}
      </h2>
      <dl className="st-meta">
        <dt>Id</dt>
        <dd className="st-mono">{asset.id}</dd>
        <dt>Kind</dt>
        <dd className="st-mono">{asset.kind}</dd>
        <dt>Size</dt>
        <dd className="st-mono">
          {asset.width} × {asset.height}
        </dd>
        <dt>Frames</dt>
        <dd className="st-mono">{asset.frameCount}</dd>
        <dt>File</dt>
        <dd className="st-mono" data-testid="sample-preview-url">
          {sampleUrl(asset.file)}
        </dd>
      </dl>
      <div className="st-sec-head">
        <span>USED BY</span>
      </div>
      <div className="st-chips">
        {asset.consumers.map((consumer) => {
          const path = consumerPath(consumer);
          return path ? (
            <a key={consumer} className="st-chip link" href={hrefFor(path)} data-testid={`sample-consumer-${consumer}`}>
              {consumerLabel(consumer)}
            </a>
          ) : (
            <span key={consumer} className="st-chip" data-testid={`sample-consumer-${consumer}`}>
              {consumerLabel(consumer)}
            </span>
          );
        })}
      </div>
      {provenance && (
        <p className="st-fine st-provenance" data-testid="sample-provenance">
          <strong>{provenance.origin}.</strong> {provenance.statement}
        </p>
      )}
    </aside>
  );
}

export function SamplesPage() {
  const status = useSamples((state) => state.status);
  const error = useSamples((state) => state.error);
  const manifest = useSamples((state) => state.manifest);
  const filter = useSamples((state) => state.filter);
  const selectedId = useSamples((state) => state.selectedId);
  const load = useSamples((state) => state.load);
  const select = useSamples((state) => state.select);
  const setFilter = useSamples((state) => state.setFilter);

  useEffect(() => {
    void load();
  }, [load]);

  const assets = visibleAssets(manifest, filter);
  const selected = manifest?.assets.find((asset) => asset.id === selectedId) ?? null;
  const consumers = manifest ? manifestConsumers(manifest) : [];
  const showProject = filter === 'all' || (SAMPLE_PROJECT_CONSUMERS as readonly string[]).includes(filter);

  return (
    <div data-testid="page-samples">
      <PageHeader
        crumb
        heading="Sample Library"
        lead="Original art that ships with the studio. Every file is served from this site, and opening one never calls Google."
      />

      {status === 'loading' && (
        <div className="st-progress" data-testid="samples-loading">
          <span className="st-spinner" aria-hidden="true" />
          Loading the sample manifest…
        </div>
      )}

      {status === 'error' && (
        <div className="st-banner error" role="alert" data-testid="samples-error">
          <p>The sample library could not load: {error}</p>
          <button type="button" className="st-btn" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}

      {manifest && (
        <>
          <div className="st-seg" role="group" aria-label="Filter by tool" data-testid="sample-filters">
            <button
              type="button"
              className={filter === 'all' ? 'active' : undefined}
              aria-pressed={filter === 'all'}
              data-testid="sample-filter-all"
              onClick={() => setFilter('all')}
            >
              All ({manifest.assets.length})
            </button>
            {consumers.map((consumer) => (
              <button
                key={consumer}
                type="button"
                className={filter === consumer ? 'active' : undefined}
                aria-pressed={filter === consumer}
                data-testid={`sample-filter-${consumer}`}
                onClick={() => setFilter(consumer)}
              >
                {consumerLabel(consumer)}
              </button>
            ))}
          </div>

          {showProject && <SampleProjectPanel />}

          <div className="st-samples">
            <ul className="st-sample-grid" data-testid="sample-grid">
              {assets.map((asset) => (
                <li key={asset.id}>
                  <button
                    type="button"
                    className={`st-sample st-panel${asset.id === selectedId ? ' selected' : ''}`}
                    aria-pressed={asset.id === selectedId}
                    data-testid={`sample-${asset.id}`}
                    onClick={() => select(asset.id)}
                  >
                    <span className="st-checker st-sample-thumb">
                      <SampleImage asset={asset} />
                    </span>
                    <span className="st-card-title">{asset.name}</span>
                    <span className="st-mono st-fine">
                      {asset.kind} · {asset.width}×{asset.height}
                      {asset.frameCount > 1 ? ` · ${asset.frameCount} frames` : ''}
                    </span>
                  </button>
                </li>
              ))}
              {assets.length === 0 && <li className="st-fine">No samples for this tool.</li>}
            </ul>
            {selected ? <Preview asset={selected} /> : <aside className="st-panel st-preview st-fine">Select a sample to preview it.</aside>}
          </div>

        </>
      )}
    </div>
  );
}
