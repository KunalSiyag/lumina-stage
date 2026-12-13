import { RgbaCanvas } from './RgbaCanvas';
import { hrefFor } from '../router';
import { useSampleProject } from '../samples/sampleProjectStore';
import { SAMPLE_PROJECT_CONSUMERS, type SampleClip } from '../samples/sampleProject';
import { consumerLabel, consumerPath } from '../tools';

function ClipRow({ clip }: { clip: SampleClip }) {
  return (
    <li className="st-sclip" data-testid={`sample-project-clip-${clip.name}`} data-frame-count={clip.frames.length} data-fps={clip.fps}>
      <div className="st-sclip-head">
        <strong className="st-mono">{clip.name}</strong>
        <span className="st-fine st-mono">
          {clip.frames.length} {clip.frames.length === 1 ? 'frame' : 'frames'} · {clip.fps} fps · {clip.loop ? 'loop' : 'once'}
        </span>
      </div>
      <div className="st-sclip-frames st-checker">
        {clip.frames.map((frame, index) => (
          <RgbaCanvas
            key={clip.frameAssetIds[index]}
            image={frame}
            label={`${clip.name} frame ${index + 1} of ${clip.frames.length}`}
            testId={`sample-project-frame-${clip.name}-${index}`}
            className="st-sclip-frame"
          />
        ))}
      </div>
    </li>
  );
}

export function SampleProjectPanel() {
  const status = useSampleProject((state) => state.status);
  const error = useSampleProject((state) => state.error);
  const project = useSampleProject((state) => state.project);
  const ensure = useSampleProject((state) => state.ensure);
  const build = () => void ensure().catch(() => undefined);

  return (
    <section className="st-panel st-sproject" aria-labelledby="sample-project-title" data-testid="sample-project" data-status={status}>
      <div className="st-sproject-head">
        <div>
          <div className="st-sec-head" id="sample-project-title">
            <span>SAMPLE SPRITE PROJECT</span>
          </div>
          <p className="st-text">
            The Fox Mechanic anchor with an idle, a walk and a jump clip, cut by alpha shape and aligned onto one shared cell in the pipeline
            worker. The Sprite Generator, Relightable Sprites and Playtest Arena start from these frames. It lives in this tab only and is
            never saved on its own.
          </p>
        </div>
        {status === 'idle' && (
          <button type="button" className="st-btn-accent" data-testid="sample-project-build" onClick={build}>
            Build the sample project
          </button>
        )}
      </div>

      {status === 'building' && (
        <div className="st-progress" role="status" data-testid="sample-project-building">
          <span className="st-spinner" aria-hidden="true" />
          Slicing and aligning the sample strips…
        </div>
      )}

      {status === 'error' && (
        <div className="st-banner error" role="alert" data-testid="sample-project-error">
          <p>The sample project could not be built: {error}</p>
          <button type="button" className="st-btn" data-testid="sample-project-retry" onClick={build}>
            Try again
          </button>
        </div>
      )}

      {project && (
        <>
          <dl className="st-meta st-sproject-meta" data-testid="sample-project-meta">
            <dt>Name</dt>
            <dd data-testid="sample-project-name">{project.name}</dd>
            <dt>Anchor</dt>
            <dd className="st-mono">
              {project.anchor.sampleId} · {project.anchor.visibleHeight}px tall
            </dd>
            <dt>Cell</dt>
            <dd className="st-mono" data-testid="sample-project-cell">
              {project.alignment.cell?.w} × {project.alignment.cell?.h}, pivot bottom-centre
            </dd>
            <dt>Storage</dt>
            <dd>Memory only, nothing is written to this browser</dd>
          </dl>
          <ul className="st-sclips" data-testid="sample-project-clips">
            {project.clips.map((clip) => (
              <ClipRow key={clip.id} clip={clip} />
            ))}
          </ul>
          <div className="st-sec-head">
            <span>OPENS IN</span>
          </div>
          <div className="st-chips">
            {SAMPLE_PROJECT_CONSUMERS.map((consumer) => {
              const path = consumerPath(consumer);
              return path ? (
                <a key={consumer} className="st-chip link" href={hrefFor(path)} data-testid={`sample-project-consumer-${consumer}`}>
                  {consumerLabel(consumer)}
                </a>
              ) : (
                <span key={consumer} className="st-chip" data-testid={`sample-project-consumer-${consumer}`}>
                  {consumerLabel(consumer)}
                </span>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
