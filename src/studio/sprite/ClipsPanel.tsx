import { useState } from 'react';
import { suggestClipName, validateClipName } from './boxOps';
import {
  createClipFromStrip,
  createSingleFrameClipFromAnchor,
  createSingleFrameClipFromStrip,
  deleteClip,
  importSingleFrameClipFile,
  openClipInEditor,
} from './editorActions';
import { useEditorFlow } from './editorFlow';
import { useSprite } from './spriteStore';
import { useStripFlow } from './stripFlow';
import { sliceView } from './stripSlicing';

type AddMode = 'strip' | 'strip-frame' | 'single-image';

export function ClipsPanel() {
  const strips = useSprite((state) => state.strips);
  const activeStripId = useSprite((state) => state.activeStripId);
  const clips = useSprite((state) => state.clips);
  const activeClipId = useSprite((state) => state.preview.activeClipId);
  const selectActiveClip = useSprite((state) => state.selectActiveClip);
  const renameClip = useSprite((state) => state.renameClip);
  const updateClipPlayback = useSprite((state) => state.updateClipPlayback);
  const reorderClip = useSprite((state) => state.reorderClip);
  useStripFlow((state) => state.slices);

  const busy = useEditorFlow((state) => state.busy);
  const activeStrip = strips.find((strip) => strip.assetId === activeStripId) ?? null;
  const activeSlice = activeStrip ? sliceView(activeStrip.assetId) : null;
  const stripFrameCount = activeSlice?.frames.length ?? 0;

  const [addMode, setAddMode] = useState<AddMode>(activeStrip ? 'strip' : 'single-image');
  const [nameDraft, setNameDraft] = useState<{ key: string; value: string } | null>(null);
  const [newFps, setNewFps] = useState<number>(12);
  const [newLoop, setNewLoop] = useState<boolean>(true);
  const [pickedFrame, setPickedFrame] = useState<number>(0);
  const [formError, setFormError] = useState<string | null>(null);

  const activeClip = clips.find((clip) => clip.id === activeClipId) ?? clips[0] ?? null;
  const [renameDraft, setRenameDraft] = useState<{ clipId: string; text: string } | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);

  const effectiveMode: AddMode = !activeStrip && addMode !== 'single-image' ? 'single-image' : addMode;
  const suggestionKey = `${activeStrip?.assetId ?? 'none'}|${effectiveMode}|${clips.length}`;
  const seed =
    effectiveMode === 'strip' && activeStrip
      ? activeStrip.label
      : effectiveMode === 'strip-frame'
        ? 'jump'
        : 'pose';
  const suggestedName = suggestClipName(seed, clips.map((clip) => clip.name));
  const newName = nameDraft && nameDraft.key === suggestionKey ? nameDraft.value : suggestedName;
  const safePickedFrame = stripFrameCount > 0 ? Math.min(pickedFrame, stripFrameCount - 1) : 0;

  const renameValue = renameDraft && activeClip && renameDraft.clipId === activeClip.id ? renameDraft.text : (activeClip?.name ?? '');
  const locked = busy !== null;

  async function onCreateClip() {
    setFormError(null);
    const err = validateClipName(newName, clips.map((clip) => clip.name));
    if (err) {
      setFormError(err);
      return;
    }
    if (!Number.isFinite(newFps) || newFps <= 0 || newFps > 60) {
      setFormError('FPS must be between 1 and 60.');
      return;
    }
    let created: unknown;
    if (effectiveMode === 'strip') {
      if (!activeStrip) {
        setFormError('Import a strip first.');
        return;
      }
      created = await createClipFromStrip(activeStrip.assetId, { name: newName, fps: newFps, loop: newLoop });
    } else if (effectiveMode === 'strip-frame') {
      if (!activeStrip) {
        setFormError('Import a strip first.');
        return;
      }
      created = await createSingleFrameClipFromStrip(activeStrip.assetId, safePickedFrame, { name: newName, fps: newFps, loop: newLoop });
    } else {
      created = await createSingleFrameClipFromAnchor({ name: newName, fps: newFps, loop: newLoop });
    }
    if (created) setNameDraft(null);
  }

  async function onUploadSingleFrame(file: File | null) {
    if (!file) return;
    setFormError(null);
    const err = validateClipName(newName, clips.map((clip) => clip.name));
    if (err) {
      setFormError(err);
      return;
    }
    if (!Number.isFinite(newFps) || newFps <= 0 || newFps > 60) {
      setFormError('FPS must be between 1 and 60.');
      return;
    }
    const created = await importSingleFrameClipFile(file, { name: newName, fps: newFps, loop: newLoop });
    if (created) setNameDraft(null);
  }

  function onCommitRename() {
    if (!activeClip) return;
    const err = validateClipName(renameValue, clips.map((clip) => clip.name), activeClip.name);
    if (err) {
      setRenameError(err);
      return;
    }
    setRenameError(null);
    renameClip(activeClip.id, renameValue);
    setRenameDraft(null);
  }

  return (
    <section className="st-panel st-clips-panel" aria-label="Project clips" data-testid="clips-panel">
      <div className="st-sec-head">
        <span>CLIPS ({clips.length})</span>
        <span className="st-hint">Ordered for sheets &amp; exports</span>
      </div>

      {clips.length === 0 ? (
        <p className="st-fine st-clips-empty" data-testid="clips-empty">
          No clips yet. Add a multi-frame clip from your strip, or a single-frame clip (like jump or idle pose), below.
        </p>
      ) : (
        <ul className="st-clip-list" data-testid="clip-list" data-count={clips.length}>
          {clips.map((clip, index) => {
            const isActive = activeClip?.id === clip.id;
            const single = clip.frameAssetIds.length === 1;
            const cellW = clip.frames[0]?.width ?? null;
            const cellH = clip.frames[0]?.height ?? null;
            return (
              <li
                key={clip.id}
                className={`st-clip-item${isActive ? ' active' : ''}`}
                data-testid={`clip-item-${clip.id}`}
                data-clip-name={clip.name}
                data-active={isActive ? 'true' : 'false'}
                data-single-frame={single ? 'true' : 'false'}
              >
                <button
                  type="button"
                  className="st-clip-select"
                  data-testid={`clip-select-${clip.id}`}
                  aria-pressed={isActive}
                  onClick={() => {
                    selectActiveClip(clip.id);
                    setRenameDraft(null);
                    setRenameError(null);
                  }}
                >
                  <span className="st-clip-name">{clip.name}</span>
                  <span className="st-mono st-fine">
                    {clip.frameAssetIds.length} {single ? 'frame' : 'frames'} · {clip.fps} fps{clip.loop ? ' · loop' : ' · once'}
                    {cellW && cellH ? ` · ${cellW}×${cellH}` : ''}
                  </span>
                </button>
                <div className="st-clip-actions">
                  {clip.manualBoxes !== null && <span className="st-chip amber">Manual</span>}
                  {single && <span className="st-chip">1f</span>}
                  <button
                    type="button"
                    className="st-btn"
                    aria-label={`Move clip ${clip.name} up`}
                    data-testid={`clip-up-${clip.id}`}
                    disabled={locked || index === 0}
                    onClick={() => reorderClip(index, index - 1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="st-btn"
                    aria-label={`Move clip ${clip.name} down`}
                    data-testid={`clip-down-${clip.id}`}
                    disabled={locked || index === clips.length - 1}
                    onClick={() => reorderClip(index, index + 1)}
                  >
                    ↓
                  </button>
                  {clip.stripAssetId && (
                    <button
                      type="button"
                      className="st-btn"
                      data-testid={`clip-edit-boxes-${clip.id}`}
                      disabled={locked}
                      onClick={() => void openClipInEditor(clip.id)}
                    >
                      Edit boxes
                    </button>
                  )}
                  <button
                    type="button"
                    className="st-btn st-btn-danger"
                    aria-label={`Delete clip ${clip.name}`}
                    data-testid={`clip-delete-${clip.id}`}
                    disabled={locked}
                    onClick={() => void deleteClip(clip.id)}
                  >
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {activeClip && (
        <div className="st-clip-settings" data-testid="clip-selected-settings">
          <div className="st-sec-head">
            <span>SELECTED CLIP</span>
            <span className="st-mono st-hint">{activeClip.name}</span>
          </div>
          <div className="st-clip-edit-row">
            <label className="st-clip-field-grow">
              <span className="st-label">Name</span>
              <input
                className="st-input"
                type="text"
                maxLength={60}
                data-testid="clip-edit-name"
                value={renameValue}
                onChange={(event) => {
                  setRenameDraft({ clipId: activeClip.id, text: event.target.value });
                  setRenameError(null);
                }}
              />
            </label>
            <button
              type="button"
              className="st-btn"
              data-testid="clip-edit-name-apply"
              disabled={locked || renameValue.trim() === activeClip.name}
              onClick={onCommitRename}
            >
              Rename
            </button>
          </div>
          {renameError && (
            <p className="st-box-error" role="alert" data-testid="clip-edit-name-error">
              {renameError}
            </p>
          )}
          <div className="st-clip-edit-row">
            <label>
              <span className="st-label">FPS</span>
              <input
                className="st-input st-mono st-box-num"
                type="number"
                min={1}
                max={60}
                step={1}
                data-testid="clip-edit-fps"
                value={activeClip.fps}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (Number.isFinite(next) && next >= 1 && next <= 60) updateClipPlayback(activeClip.id, { fps: next });
                }}
              />
            </label>
            <label className="st-check st-clip-loop-check">
              <input
                type="checkbox"
                data-testid="clip-edit-loop"
                checked={activeClip.loop}
                onChange={(event) => updateClipPlayback(activeClip.id, { loop: event.target.checked })}
              />
              <span>Loop clip</span>
            </label>
          </div>
        </div>
      )}

      <div className="st-divider" />

      <div className="st-clip-add" data-testid="clip-add-section">
        <div className="st-sec-head">
          <span>ADD CLIP</span>
          <span className="st-hint">Multi-frame or 1-frame</span>
        </div>

        <div className="st-seg" role="group" aria-label="New clip source">
          {activeStrip && (
            <>
              <button
                type="button"
                className={effectiveMode === 'strip' ? 'active' : ''}
                data-testid="clip-source-strip"
                onClick={() => {
                  setAddMode('strip');
                  setFormError(null);
                }}
              >
                From strip ({stripFrameCount}f)
              </button>
              <button
                type="button"
                className={effectiveMode === 'strip-frame' ? 'active' : ''}
                data-testid="clip-source-strip-frame"
                onClick={() => {
                  setAddMode('strip-frame');
                  setFormError(null);
                }}
              >
                1 frame from strip
              </button>
            </>
          )}
          <button
            type="button"
            className={effectiveMode === 'single-image' ? 'active' : ''}
            data-testid="clip-source-single-image"
            onClick={() => {
              setAddMode('single-image');
              setFormError(null);
            }}
          >
            Single image
          </button>
        </div>

        <div className="st-clip-form">
          <div className="st-clip-edit-row">
            <label className="st-clip-field-grow">
              <span className="st-label">Clip name</span>
              <input
                className="st-input"
                type="text"
                maxLength={60}
                data-testid="clip-new-name"
                value={newName}
                onChange={(event) => {
                  setNameDraft({ key: suggestionKey, value: event.target.value });
                  setFormError(null);
                }}
              />
            </label>
            <label>
              <span className="st-label">FPS</span>
              <input
                className="st-input st-mono st-box-num"
                type="number"
                min={1}
                max={60}
                step={1}
                data-testid="clip-new-fps"
                value={newFps}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (Number.isFinite(next)) setNewFps(next);
                }}
              />
            </label>
          </div>

          {effectiveMode === 'strip-frame' && stripFrameCount > 0 && (
            <label className="st-clip-frame-pick">
              <span className="st-label">Frame to copy from {activeStrip?.label}</span>
              <select
                className="st-input"
                data-testid="clip-single-frame-index"
                value={safePickedFrame}
                onChange={(event) => setPickedFrame(Number(event.target.value))}
              >
                {Array.from({ length: stripFrameCount }, (_, index) => (
                  <option key={index} value={index}>
                    Frame #{index + 1}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="st-check">
            <input type="checkbox" data-testid="clip-new-loop" checked={newLoop} onChange={(event) => setNewLoop(event.target.checked)} />
            <span>Loop clip</span>
          </label>

          {formError && (
            <p className="st-box-error" role="alert" data-testid="clip-form-error">
              {formError}
            </p>
          )}

          {effectiveMode !== 'single-image' ? (
            <div className="st-row">
              <button
                type="button"
                className="st-btn-accent"
                data-testid="clip-create"
                disabled={locked || stripFrameCount === 0}
                onClick={() => void onCreateClip()}
              >
                {busy === 'clip'
                  ? 'Aligning…'
                  : effectiveMode === 'strip'
                    ? `Add clip & align (${stripFrameCount} ${stripFrameCount === 1 ? 'frame' : 'frames'})`
                    : 'Add 1-frame clip & align'}
              </button>
            </div>
          ) : (
            <div className="st-clip-single-actions">
              <button
                type="button"
                className="st-btn-accent"
                data-testid="clip-create-from-anchor"
                disabled={locked}
                onClick={() => void onCreateClip()}
              >
                {busy === 'clip' ? 'Aligning…' : 'Use approved anchor (1 frame)'}
              </button>
              <label className="st-clip-upload-label">
                <span className="st-fine">Or upload a single-frame PNG:</span>
                <input
                  className="st-file"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  data-testid="clip-upload-single"
                  disabled={locked}
                  onChange={(event) => {
                    const file = event.target.files?.item(0) ?? null;
                    void onUploadSingleFrame(file);
                    event.target.value = '';
                  }}
                />
              </label>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
