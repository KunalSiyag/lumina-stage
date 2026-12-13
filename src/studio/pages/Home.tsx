import { PageHeader } from '../components/PageHeader';
import { hrefFor } from '../router';
import { HUB_TOOLS } from '../tools';

export function HomePage() {
  return (
    <div data-testid="page-home">
      <section className="st-hero">
        <div className="st-hero-copy">
          <PageHeader
            kicker="SPRITE TOOLS FOR 2D GAMES"
            heading="Sprite Studio"
            lead="Design a character, generate animation strips, slice and align the frames in your browser, and export files your game engine can import. Every tool also runs from the built-in sample library, so you can try it without a key."
          />
          <div className="st-row">
            <a className="st-btn-accent lg" href={hrefFor('/samples')} data-testid="home-sample-entry">
              Open the sample library
            </a>
            <a className="st-btn lg" href={hrefFor('/sprites')} data-testid="home-open-sprites">
              Start with the Sprite Generator
            </a>
          </div>
          <p className="st-fine">No key, no account, nothing leaves your browser until you press a generate button.</p>
        </div>
        <figure className="st-hero-figure st-panel">
          <div className="st-checker st-hero-frame">
            <img src="demo/fox-anchor.png" alt="Fox Mechanic sample character" width={702} height={768} data-testid="home-hero-image" />
          </div>
          <figcaption className="st-mono st-fine">Fox Mechanic · original sample art</figcaption>
        </figure>
      </section>

      <section aria-labelledby="home-tools">
        <div className="st-sec-head" id="home-tools">
          <span>TOOLS</span>
          <span className="st-hint">Each one opens with a sample</span>
        </div>
        <div className="st-grid" data-testid="home-tools">
          {HUB_TOOLS.map((tool) => (
            <a key={tool.slug} className="st-card st-panel" href={hrefFor(tool.path)} data-testid={`home-tool-${tool.slug}`}>
              <span className="st-card-head">
                <span className="st-card-title">{tool.heading}</span>
                {!tool.ready && <span className="st-chip">Soon</span>}
              </span>
              <span className="st-card-text">{tool.summary}</span>
              <span className="st-card-foot st-mono">Sample: {tool.sample}</span>
            </a>
          ))}
        </div>
      </section>

      <section aria-labelledby="home-stage" className="st-section">
        <div className="st-sec-head" id="home-stage">
          <span>CINEMA STAGE</span>
          <span className="st-hint">A separate page</span>
        </div>
        <a className="st-card st-panel st-card-wide" href="stage.html" data-testid="home-link-cinema-stage">
          <span className="st-card-title">Cinema Stage ↗</span>
          <span className="st-card-text">
            Relight five painted sets with real-time ray-traced studio lights, camera moves and film looks.
          </span>
        </a>
      </section>
    </div>
  );
}
