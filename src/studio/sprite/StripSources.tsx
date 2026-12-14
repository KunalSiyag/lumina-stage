import { useEffect, useState, useSyncExternalStore, type DragEvent } from 'react';
import { MAX_STRIP_FRAMES, MIN_STRIP_FRAMES, estimateCostUsd, formatUsd, getGeminiState, stripAspectRatio, subscribeGemini } from '../../shared/gemini';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { useSamples } from '../samples/samplesStore';
import { useKeyStore } from '../state/keyStore';
import { useUi } from '../state/ui';
import { useAnchorFlow } from './anchorFlow';
import { GenerationError } from './GenerationError';
import { useSprite } from './spriteStore';
import { useStripFlow } from './stripFlow';
import { generateStrip } from './stripGenerate';
import { importStripFile, loadSampleStrip } from './stripImport';
import { STRIP_IMAGE_SIZE, STRIP_REFERENCE_COUNT, previewGuide } from './stripRequest';

function Busy({ children }: { children: string }) {
  return (
    <div className="st-progress" role="status" data-testid="strip-busy">
      <span className="st-spinner" aria-hidden="true" />
      {children}
    </div>
  );
}

function SampleSource({ disabled }: { disabled: boolean }) {
  const manifest = useSamples((state) => state.manifest);
  const status = useSamples((state) => state.status);
  const error = useSamples((state) => state.error);
  const busy = useStripFlow((state) => state.busy);
  const held = useSprite((state) => state.strips);

  useEffect(() => {
    void useSamples.getState().load();
  }, []);

  const strips = (manifest?.assets ?? []).filter((asset) => asset.kind === 'strip');
  return (
    <section className="st-panel st-source" aria-labelledby="strip-src-sample" data-testid="strip-source-sample">
      <div className="st-sec-head" id="strip-src-sample">
        <span>SAMPLE</span>
        <span className="st-hint">No key needed</span>
      </div>
      <p className="st-text">Fox Mechanic strips ship with the studio as original transparent art. They go straight to the slicer; nothing is sent to Google.</p>
      <div className="st-row">
        {strips.map((asset) => (
          <button
            key={asset.id}
            type="button"
            className="st-btn-accent"
            data-testid={`strip-sample-${asset.id}`}
            disabled={disabled}
            title={asset.name}
            onClick={() => void loadSampleStrip(asset.id)}
          >
            {held.some((strip) => strip.sampleId === asset.id) ? 'Show the' : 'Use the'} {asset.animation ?? asset.id} strip · {asset.frameCount} frames
          </button>
        ))}
      </div>
      {status === 'loading' && <p className="st-fine">Reading the sample list…</p>}
      {status === 'error' && (
        <p className="st-notice" role="alert" data-testid="strip-sample-error">
          The sample list could not load: {error}
        </p>
      )}
      {busy === 'sample' && <Busy>Reading and slicing the sample strip…</Busy>}
    </section>
  );
}

function UploadSource({ disabled }: { disabled: boolean }) {
  const busy = useStripFlow((state) => state.busy);
  const [dragging, setDragging] = useState(false);

  function take(files: FileList | null) {
    const file = files?.item(0);
    if (file) void importStripFile(file);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    if (!disabled) take(event.dataTransfer.files);
  }

  return (
    <section
      className={`st-panel st-source st-dropzone${dragging ? ' dragging' : ''}`}
      aria-labelledby="strip-src-upload"
      data-testid="strip-source-upload"
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <div className="st-sec-head" id="strip-src-upload">
        <span>UPLOAD</span>
        <span className="st-hint">Stays in this browser</span>
      </div>
      <p className="st-text">A row of animation frames on a transparent background, as a PNG. Frames need not be evenly spaced; the slicer finds them by their pixels.</p>
      <label className="st-label" htmlFor="st-strip-file">
        <span>Strip image</span>
      </label>
      <input
        id="st-strip-file"
        className="st-file"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        disabled={disabled}
        data-testid="strip-upload"
        onChange={(event) => {
          take(event.target.files);
          event.target.value = '';
        }}
      />
      {busy === 'upload' && <Busy>Reading and slicing the image…</Busy>}
    </section>
  );
}

function GenerateSource({ disabled }: { disabled: boolean }) {
  const prompt = useStripFlow((state) => state.prompt);
  const setPrompt = useStripFlow((state) => state.setPrompt);
  const frameCount = useStripFlow((state) => state.frameCount);
  const setFrameCount = useStripFlow((state) => state.setFrameCount);
  const promptNotice = useStripFlow((state) => state.promptNotice);
  const generation = useStripFlow((state) => state.generation);
  const guide = useStripFlow((state) => state.guide);
  const dismissFailure = useStripFlow((state) => state.dismissFailure);
  const gemini = useSyncExternalStore(subscribeGemini, getGeminiState);
  const anchorGenerating = useAnchorFlow((state) => state.generation.status === 'running');
  const keyPresent = useKeyStore((state) => state.present);
  const devProxy = useKeyStore((state) => state.devProxy);
  const openKeyPanel = useUi((state) => state.openKeyPanel);
  const held = useSprite((state) => state.strips);
  const manifest = useSamples((state) => state.manifest);

  useEffect(() => {
    void previewGuide(frameCount);
  }, [frameCount]);

  const running = generation.status === 'running';
  const locked = disabled || running || (gemini.inFlight && !running) || anchorGenerating;
  const aspect = stripAspectRatio(frameCount);
  const cost = formatUsd(estimateCostUsd({ imageSize: STRIP_IMAGE_SIZE, referenceCount: STRIP_REFERENCE_COUNT }));
  const failure = generation.failure;
  const keyText = keyPresent ? 'A key is saved in this browser.' : devProxy ? 'The local dev server holds a key.' : 'No key is saved in this browser.';
  const sampleStrips = (manifest?.assets ?? []).filter((asset) => asset.kind === 'strip');
  const fallbackSample = sampleStrips.find((asset) => !held.some((strip) => strip.sampleId === asset.id)) ?? sampleStrips[0];

  return (
    <section className="st-panel st-source" aria-labelledby="strip-src-describe" data-testid="strip-source-generate">
      <div className="st-sec-head" id="strip-src-describe">
        <span>DESCRIBE</span>
        <span className="st-hint">Sends a real, priced request</span>
      </div>
      <label className="st-label" htmlFor="st-strip-prompt">
        <span>What the animation shows</span>
      </label>
      <textarea id="st-strip-prompt" className="st-input" rows={3} value={prompt} data-testid="strip-prompt" onChange={(event) => setPrompt(event.target.value)} />
      <label className="st-label" htmlFor="st-strip-frames">
        <span>Frames in the strip</span>
      </label>
      <select
        id="st-strip-frames"
        className="st-input"
        value={frameCount}
        data-testid="strip-frames"
        onChange={(event) => setFrameCount(Number(event.target.value))}
      >
        {Array.from({ length: MAX_STRIP_FRAMES - MIN_STRIP_FRAMES + 1 }, (_, i) => MIN_STRIP_FRAMES + i).map((count) => (
          <option key={count} value={count}>
            {count} frames · {stripAspectRatio(count)}
          </option>
        ))}
      </select>
      {promptNotice && (
        <p className="st-notice" role="status" data-testid="strip-prompt-notice">
          {promptNotice}
        </p>
      )}

      <dl
        className="st-meta st-strip-request"
        data-testid="strip-request"
        data-size={STRIP_IMAGE_SIZE}
        data-aspect={aspect}
        data-frames={frameCount}
        data-references={STRIP_REFERENCE_COUNT}
      >
        <dt>Size</dt>
        <dd className="st-mono" data-testid="strip-request-size">
          {STRIP_IMAGE_SIZE} · {aspect} · transparent PNG
        </dd>
        <dt>Sends</dt>
        <dd data-testid="strip-request-refs">The approved anchor, plus the layout guide below as a layout-only reference ({STRIP_REFERENCE_COUNT} images)</dd>
      </dl>
      {guide && (
        <figure className="st-guide" data-testid="strip-guide" data-frames={guide.guide.frameCount} data-aspect={guide.guide.aspectRatio} data-hash={guide.hash}>
          <div className="st-guide-frame">
            <RgbaCanvas
              image={guide.guide.image}
              label={`Layout guide: ${guide.guide.frameCount} equal cells and one ground line`}
              testId="strip-guide-canvas"
              className="st-guide-canvas"
            />
            <svg
              className="st-guide-lines"
              viewBox={`0 0 ${guide.guide.image.width} ${guide.guide.image.height}`}
              preserveAspectRatio="none"
              aria-hidden="true"
              data-testid="strip-guide-lines"
            >
              {guide.guide.dividerXs.map((x, index) => (
                <line key={x} className="st-guide-divider" x1={x} x2={x} y1={0} y2={guide.guide.image.height} vectorEffect="non-scaling-stroke" data-testid={`strip-guide-divider-${index}`} />
              ))}
              <line
                className="st-guide-ground"
                x1={0}
                x2={guide.guide.image.width}
                y1={guide.guide.groundY + guide.guide.groundWidth / 2}
                y2={guide.guide.groundY + guide.guide.groundWidth / 2}
                vectorEffect="non-scaling-stroke"
                data-testid="strip-guide-ground"
              />
            </svg>
          </div>
          <figcaption className="st-fine">
            Layout guide, drawn here: {guide.guide.frameCount} equal cells and one ground line. It shows the model where frames go and is never part of the result.
          </figcaption>
        </figure>
      )}

      <p className="st-cost" data-testid="strip-cost">
        One {STRIP_IMAGE_SIZE} transparent strip with {STRIP_REFERENCE_COUNT} reference images costs about <strong>{cost}</strong> on a paid key. Nothing is sent until you
        press the button, and the app never retries.
      </p>
      <div className="st-row">
        <button type="button" className="st-btn-accent" data-testid="strip-generate" disabled={locked} onClick={() => void generateStrip()}>
          {running ? 'Waiting for Google…' : `Generate ${frameCount}-frame strip · about ${cost}`}
        </button>
        <button type="button" className="st-btn" data-testid="strip-open-key" onClick={openKeyPanel}>
          Key panel
        </button>
      </div>
      <p className="st-fine" data-testid="strip-key-status">
        {keyText}
      </p>
      {gemini.inFlight && !running && <p className="st-fine">Another generation is running. Wait for it to finish.</p>}

      <div aria-live="polite" data-testid="strip-generation" data-status={generation.status} data-attempts={generation.attempts}>
        {running && (
          <div className="st-progress" data-testid="strip-generating">
            <span className="st-spinner" aria-hidden="true" />
            Request sent. Google can take up to 300 seconds; it stops after that.
          </div>
        )}
        {failure && (
          <GenerationError
            prefix="strip"
            failure={failure}
            kept={held.length > 0 ? 'Your approved anchor and the strips already in the project were not changed.' : 'Your approved anchor was not changed.'}
            fallback={{
              label: 'Use a sample strip instead',
              disabled: disabled || !fallbackSample,
              onUse: () => {
                dismissFailure();
                if (fallbackSample) void loadSampleStrip(fallbackSample.id);
              },
            }}
            onOpenKey={openKeyPanel}
            onDismiss={dismissFailure}
          />
        )}
      </div>
    </section>
  );
}

export function StripSources() {
  const busy = useStripFlow((state) => state.busy);
  const importError = useStripFlow((state) => state.importError);
  const dismiss = useStripFlow((state) => state.dismissImportError);
  const generating = useStripFlow((state) => state.generation.status === 'running');
  const disabled = busy !== null || generating;

  return (
    <div className="st-anchor-sources" data-testid="strip-sources">
      {importError && (
        <div className="st-banner error" role="alert" data-testid="strip-import-error">
          <p>{importError}</p>
          <div className="st-row">
            <button type="button" className="st-btn" data-testid="strip-import-error-dismiss" onClick={dismiss}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      <SampleSource disabled={disabled} />
      <UploadSource disabled={disabled} />
      <GenerateSource disabled={disabled} />
    </div>
  );
}
