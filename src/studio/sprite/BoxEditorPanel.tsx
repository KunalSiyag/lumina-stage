import { useState } from 'react';
import { describeResult, resolveBoxes, validateBoxes } from '../../shared/pipeline/slice';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { BoxCanvas } from './BoxCanvas';
import { boxesEqual } from './boxOps';
import { applyManualBoxes, resetToAutoBoxes } from './editorActions';
import { useEditorFlow } from './editorFlow';
import { useSprite } from './spriteStore';
import { useStripFlow } from './stripFlow';
import { sliceView } from './stripSlicing';

interface IntFieldProps {
  value: number;
  label: string;
  testId: string;
  disabled?: boolean;
  onCommit: (next: number) => void;
}

/** Integer input that lets users backspace or type freely while committing valid integers immediately. */
function IntField({ value, label, testId, disabled, onCommit }: IntFieldProps) {
  const [draft, setDraft] = useState<{ base: number; text: string } | null>(null);
  const shown = draft && draft.base === value ? draft.text : String(value);

  return (
    <input
      className="st-input st-mono st-box-num"
      type="number"
      step={1}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      value={shown}
      onChange={(event) => {
        const raw = event.target.value;
        const trimmed = raw.trim();
        if (/^-?\d+$/.test(trimmed)) {
          const parsed = Number(trimmed);
          setDraft({ base: parsed, text: raw });
          onCommit(parsed);
        } else {
          setDraft({ base: value, text: raw });
        }
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

export function BoxEditorPanel() {
  const strips = useSprite((state) => state.strips);
  const clips = useSprite((state) => state.clips);
  const setRequested = useSprite((state) => state.setStripRequestedCount);
  // Subscribe to strip slices so applying or resetting manual boxes re-renders immediately.
  useStripFlow((state) => state.slices);

  const target = useEditorFlow((state) => state.target);
  const draftBoxes = useEditorFlow((state) => state.draftBoxes);
  const selectedIndex = useEditorFlow((state) => state.selectedIndex);
  const tool = useEditorFlow((state) => state.tool);
  const busy = useEditorFlow((state) => state.busy);
  const setTool = useEditorFlow((state) => state.setTool);
  const selectBox = useEditorFlow((state) => state.selectBox);
  const addBox = useEditorFlow((state) => state.addBox);
  const addDrawnBox = useEditorFlow((state) => state.addDrawnBox);
  const updateBox = useEditorFlow((state) => state.updateBox);
  const replaceBox = useEditorFlow((state) => state.replaceBox);
  const deleteBox = useEditorFlow((state) => state.deleteBox);
  const reorderBox = useEditorFlow((state) => state.reorderBox);

  if (!target) return null;
  const strip = strips.find((entry) => entry.assetId === target.stripAssetId) ?? null;
  if (!strip) return null;

  const clip = target.kind === 'clip' ? clips.find((entry) => entry.id === target.clipId) ?? null : null;
  const slice = sliceView(strip.assetId);

  const appliedBoxes =
    target.kind === 'clip' && clip
      ? resolveBoxes(clip.boxes, clip.manualBoxes)
      : (slice?.result?.boxes ?? []);
  const manualApplied = target.kind === 'clip' && clip ? clip.manualBoxes !== null : slice?.mode === 'manual';
  const requestedCount = target.kind === 'clip' && clip ? clip.requestedCount : strip.requestedCount;

  const issues = validateBoxes(draftBoxes, strip.image.width, strip.image.height);
  const issueMap = new Map(issues.map((issue) => [issue.index, issue.message]));
  const invalidIndexes = new Set(issues.map((issue) => issue.index));
  const dirty = !boxesEqual(draftBoxes, appliedBoxes);
  const draftJudgement = describeResult(requestedCount, draftBoxes.length);
  const appliedJudgement = describeResult(requestedCount, appliedBoxes.length);

  const canApply = busy === null && draftBoxes.length > 0 && issues.length === 0;
  const frames = slice?.frames ?? [];
  const frameHashes = slice?.frameHashes ?? [];

  return (
    <section
      className="st-panel st-editor-panel"
      aria-label="Manual box editor"
      data-testid="box-editor"
      data-target-kind={target.kind}
      data-target-id={target.kind === 'clip' ? target.clipId : target.stripAssetId}
      data-mode={manualApplied ? 'manual' : 'auto'}
      data-dirty={dirty ? 'true' : 'false'}
    >
      <div className="st-sec-head">
        <span>
          {target.kind === 'clip' && clip ? `MANUAL BOX EDITOR · CLIP "${clip.name}"` : `MANUAL BOX EDITOR · ${strip.label}`}
        </span>
        <div className="st-editor-chips">
          <span className={`st-chip ${manualApplied ? 'amber' : ''}`} data-testid="editor-mode-chip">
            {manualApplied ? 'Manual boxes' : 'Automatic boxes'}
          </span>
          <span className={`st-chip ${appliedJudgement.status === 'match' ? 'ok' : 'amber'}`} data-testid="editor-count-chip">
            {appliedJudgement.message}
          </span>
          {dirty && (
            <span className="st-chip amber" data-testid="editor-dirty">
              Unapplied changes
            </span>
          )}
        </div>
      </div>

      {appliedJudgement.status === 'mismatch' && (
        <p className="st-banner warn" role="status" data-testid="editor-mismatch-banner">
          {manualApplied
            ? `Manual boxes currently have ${appliedBoxes.length} ${appliedBoxes.length === 1 ? 'frame' : 'frames'}, while ${requestedCount} ${requestedCount === 1 ? 'was' : 'were'} expected (${appliedJudgement.message}). Adjust the boxes or requested count below.`
            : `Automatic slicing found ${appliedBoxes.length} ${appliedBoxes.length === 1 ? 'figure' : 'figures'}, but ${requestedCount} ${requestedCount === 1 ? 'was' : 'were'} expected (${appliedJudgement.message}). Add, move, resize, delete or reorder boxes below and press Apply.`}
        </p>
      )}

      <div className="st-editor-toolbar">
        <div className="st-seg st-editor-tools" role="group" aria-label="Canvas interaction mode">
          <button
            type="button"
            className={tool === 'select' ? 'active' : ''}
            data-testid="editor-tool-select"
            aria-pressed={tool === 'select'}
            disabled={busy !== null}
            onClick={() => setTool('select')}
          >
            Select / move
          </button>
          <button
            type="button"
            className={tool === 'draw' ? 'active' : ''}
            data-testid="editor-tool-draw"
            aria-pressed={tool === 'draw'}
            disabled={busy !== null}
            onClick={() => setTool('draw')}
          >
            Draw box
          </button>
        </div>

        <button
          type="button"
          className="st-btn"
          data-testid="editor-add-box"
          disabled={busy !== null}
          onClick={() => addBox(strip.image.width, strip.image.height)}
        >
          + Add box
        </button>

        <div className="st-spacer" />

        {target.kind === 'strip' && (
          <label className="st-editor-req">
            <span className="st-fine">Expected</span>
            <input
              className="st-input st-mono st-box-num"
              type="number"
              min={1}
              max={16}
              step={1}
              aria-label="Expected frame count"
              data-testid="editor-requested"
              value={strip.requestedCount}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (Number.isInteger(next) && next >= 1 && next <= 16) setRequested(strip.assetId, next);
              }}
            />
          </label>
        )}
      </div>

      <BoxCanvas
        image={strip.image}
        label={strip.label}
        boxes={draftBoxes}
        selectedIndex={selectedIndex}
        invalidIndexes={invalidIndexes}
        tool={tool}
        disabled={busy !== null}
        onSelect={selectBox}
        onChangeBox={replaceBox}
        onAddBox={addDrawnBox}
        onDeleteBox={deleteBox}
      />

      <p className="st-fine st-editor-help">
        Strip size <span className="st-mono">{strip.image.width} × {strip.image.height} px</span> · Draft:{' '}
        <span className="st-mono" data-testid="editor-draft-summary">
          {draftBoxes.length} {draftBoxes.length === 1 ? 'box' : 'boxes'} ({draftJudgement.message})
        </span>
        . Drag a box to move it, drag any handle to resize, drag empty canvas to draw a box, or edit exact coordinates below.
      </p>

      {draftBoxes.length === 0 && (
        <p className="st-banner warn" role="status" data-testid="editor-validation-error">
          Add at least one box before applying.
        </p>
      )}
      {issues.length > 0 && (
        <p className="st-banner error" role="alert" data-testid="editor-validation-error">
          Fix {issues.length === 1 ? 'this box' : `${issues.length} boxes`} before applying: Box {issues[0]!.index + 1} — {issues[0]!.message}
        </p>
      )}

      <div className="st-box-list-wrap" data-testid="editor-box-list" data-count={draftBoxes.length}>
        {draftBoxes.length > 0 && (
          <table className="st-box-table">
            <thead>
              <tr>
                <th>Frame</th>
                <th>X</th>
                <th>Y</th>
                <th>W</th>
                <th>H</th>
                <th>Order &amp; Actions</th>
              </tr>
            </thead>
            <tbody>
              {draftBoxes.map((box, index) => {
                const selected = index === selectedIndex;
                const issue = issueMap.get(index);
                return (
                  <tr
                    key={index}
                    className={selected ? 'selected' : ''}
                    data-testid={`editor-box-row-${index}`}
                    data-selected={selected ? 'true' : 'false'}
                    data-invalid={issue ? 'true' : 'false'}
                  >
                    <td>
                      <button
                        type="button"
                        className={`st-box-index${selected ? ' active' : ''}`}
                        data-testid={`editor-box-${index}-select`}
                        onClick={() => selectBox(index)}
                      >
                        #{index + 1}
                      </button>
                    </td>
                    <td>
                      <IntField
                        value={box.x}
                        label={`Box ${index + 1} X`}
                        testId={`editor-box-${index}-x`}
                        disabled={busy !== null}
                        onCommit={(x) => updateBox(index, { x })}
                      />
                    </td>
                    <td>
                      <IntField
                        value={box.y}
                        label={`Box ${index + 1} Y`}
                        testId={`editor-box-${index}-y`}
                        disabled={busy !== null}
                        onCommit={(y) => updateBox(index, { y })}
                      />
                    </td>
                    <td>
                      <IntField
                        value={box.w}
                        label={`Box ${index + 1} width`}
                        testId={`editor-box-${index}-w`}
                        disabled={busy !== null}
                        onCommit={(w) => updateBox(index, { w })}
                      />
                    </td>
                    <td>
                      <IntField
                        value={box.h}
                        label={`Box ${index + 1} height`}
                        testId={`editor-box-${index}-h`}
                        disabled={busy !== null}
                        onCommit={(h) => updateBox(index, { h })}
                      />
                    </td>
                    <td>
                      <div className="st-box-actions">
                        <button
                          type="button"
                          className="st-btn"
                          aria-label={`Move box ${index + 1} earlier`}
                          data-testid={`editor-box-${index}-up`}
                          disabled={busy !== null || index === 0}
                          onClick={() => reorderBox(index, index - 1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="st-btn"
                          aria-label={`Move box ${index + 1} later`}
                          data-testid={`editor-box-${index}-down`}
                          disabled={busy !== null || index === draftBoxes.length - 1}
                          onClick={() => reorderBox(index, index + 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="st-btn st-btn-danger"
                          aria-label={`Delete box ${index + 1}`}
                          data-testid={`editor-box-${index}-delete`}
                          disabled={busy !== null}
                          onClick={() => deleteBox(index)}
                        >
                          Delete
                        </button>
                      </div>
                      {issue && (
                        <p className="st-box-error" data-testid={`editor-box-${index}-error`}>
                          {issue}
                        </p>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="st-editor-footer">
        <button
          type="button"
          className="st-btn-accent"
          data-testid="editor-apply"
          disabled={!canApply}
          onClick={() => void applyManualBoxes()}
        >
          {busy === 'apply' ? 'Applying…' : `Apply ${draftBoxes.length} ${draftBoxes.length === 1 ? 'box' : 'boxes'}`}
        </button>
        <button
          type="button"
          className="st-btn"
          data-testid="editor-reset-auto"
          disabled={busy !== null || (!manualApplied && !dirty)}
          onClick={() => void resetToAutoBoxes()}
        >
          Reset to automatic
        </button>
      </div>

      {frames.length > 0 && target.kind === 'strip' && (
        <div className="st-editor-frames-section">
          <div className="st-sec-head">
            <span>APPLIED SLICED FRAMES ({frames.length})</span>
            <span className="st-hint">
              {manualApplied ? 'Cropped verbatim from your manual boxes in exact order' : 'Cut by automatic alpha components'}
            </span>
          </div>
          <div className="st-strip-cells" data-testid="editor-frames" data-count={frames.length}>
            {frames.map((frame, index) => {
              const box = appliedBoxes[index];
              return (
                <figure
                  key={index}
                  className="st-strip-cell"
                  data-testid={`editor-frame-${index}`}
                  data-hash={frameHashes[index] ?? ''}
                  data-width={frame.width}
                  data-height={frame.height}
                >
                  <div className="st-checker st-strip-cell-art">
                    <RgbaCanvas
                      image={frame}
                      label={`Sliced frame ${index + 1}, ${frame.width} by ${frame.height} pixels`}
                      testId={`editor-frame-canvas-${index}`}
                      className="st-strip-cell-canvas"
                    />
                  </div>
                  <figcaption className="st-mono st-fine">
                    #{index + 1} · {frame.width} × {frame.height}
                    {box ? ` (${box.x},${box.y})` : ''}
                  </figcaption>
                </figure>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
