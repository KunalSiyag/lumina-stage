import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Box, RgbaImage } from '../../shared/image/rgba';
import { RgbaCanvas } from '../components/RgbaCanvas';
import { boxFromDrag, moveBox, RESIZE_HANDLES, resizeBox, type ResizeHandle } from './boxOps';
import type { EditorTool } from './editorFlow';

interface BoxCanvasProps {
  image: RgbaImage;
  label: string;
  boxes: readonly Box[];
  selectedIndex: number | null;
  invalidIndexes: ReadonlySet<number>;
  tool: EditorTool;
  disabled?: boolean;
  onSelect: (index: number | null) => void;
  onChangeBox: (index: number, next: Box) => void;
  onAddBox: (box: Box) => void;
  onDeleteBox: (index: number) => void;
}

type Interaction =
  | { kind: 'move'; index: number; startX: number; startY: number; origin: Box }
  | { kind: 'resize'; index: number; handle: ResizeHandle; startX: number; startY: number; origin: Box }
  | { kind: 'draw'; startX: number; startY: number; current: Box };

const HANDLE_CURSORS: Record<ResizeHandle, string> = {
  nw: 'nwse-resize',
  n: 'ns-resize',
  ne: 'nesw-resize',
  e: 'ew-resize',
  se: 'nwse-resize',
  s: 'ns-resize',
  sw: 'nesw-resize',
  w: 'ew-resize',
};

function handlePosition(box: Box, handle: ResizeHandle): { x: number; y: number } {
  const x = handle.includes('w') ? box.x : handle.includes('e') ? box.x + box.w : box.x + box.w / 2;
  const y = handle.includes('n') ? box.y : handle.includes('s') ? box.y + box.h : box.y + box.h / 2;
  return { x, y };
}

/** Interactive strip image with draggable move/resize/draw box overlay in native image pixel coordinates. */
export function BoxCanvas({
  image,
  label,
  boxes,
  selectedIndex,
  invalidIndexes,
  tool,
  disabled = false,
  onSelect,
  onChangeBox,
  onAddBox,
  onDeleteBox,
}: BoxCanvasProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [interaction, setInteraction] = useState<Interaction | null>(null);

  const handleSize = Math.max(8, Math.round(Math.max(image.width, image.height) * 0.014));
  const badgeSize = Math.max(12, Math.min(34, Math.round(Math.min(image.width, image.height) * 0.085)));

  function toImagePoint(clientX: number, clientY: number): { x: number; y: number } {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: ((clientX - rect.left) / rect.width) * image.width,
      y: ((clientY - rect.top) / rect.height) * image.height,
    };
  }

  function capturePointer(el: SVGSVGElement | null, pointerId: number) {
    try {
      el?.setPointerCapture?.(pointerId);
    } catch {
      // Synthetic pointer events and some touch browsers have no active pointer to capture.
    }
  }

  function releasePointer(el: SVGSVGElement | null, pointerId: number) {
    try {
      if (el?.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId);
    } catch {
      // Already released or never captured.
    }
  }

  function startDraw(event: PointerEvent<SVGSVGElement>) {
    if (disabled || event.button !== 0) return;
    const pt = toImagePoint(event.clientX, event.clientY);
    const initial = boxFromDrag(pt.x, pt.y, pt.x, pt.y, image.width, image.height);
    capturePointer(event.currentTarget, event.pointerId);
    setInteraction({ kind: 'draw', startX: pt.x, startY: pt.y, current: initial });
  }

  function startMove(event: PointerEvent<SVGRectElement>, index: number) {
    if (disabled || event.button !== 0) return;
    if (tool === 'draw') return;
    event.stopPropagation();
    const box = boxes[index];
    if (!box) return;
    onSelect(index);
    const pt = toImagePoint(event.clientX, event.clientY);
    capturePointer(svgRef.current, event.pointerId);
    setInteraction({ kind: 'move', index, startX: pt.x, startY: pt.y, origin: { ...box } });
  }

  function startResize(event: PointerEvent<SVGRectElement>, index: number, handle: ResizeHandle) {
    if (disabled || event.button !== 0) return;
    event.stopPropagation();
    const box = boxes[index];
    if (!box) return;
    onSelect(index);
    const pt = toImagePoint(event.clientX, event.clientY);
    capturePointer(svgRef.current, event.pointerId);
    setInteraction({ kind: 'resize', index, handle, startX: pt.x, startY: pt.y, origin: { ...box } });
  }

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    if (!interaction || disabled) return;
    const pt = toImagePoint(event.clientX, event.clientY);
    if (interaction.kind === 'move') {
      const next = moveBox(interaction.origin, pt.x - interaction.startX, pt.y - interaction.startY, image.width, image.height);
      onChangeBox(interaction.index, next);
    } else if (interaction.kind === 'resize') {
      const next = resizeBox(
        interaction.origin,
        interaction.handle,
        pt.x - interaction.startX,
        pt.y - interaction.startY,
        image.width,
        image.height,
      );
      onChangeBox(interaction.index, next);
    } else {
      const next = boxFromDrag(interaction.startX, interaction.startY, pt.x, pt.y, image.width, image.height);
      setInteraction({ ...interaction, current: next });
    }
  }

  function finishInteraction(event: PointerEvent<SVGSVGElement>) {
    if (!interaction) return;
    releasePointer(svgRef.current, event.pointerId);
    if (interaction.kind === 'draw') {
      const { current } = interaction;
      if (current.w >= 2 || current.h >= 2) {
        onAddBox(current);
      } else if (tool === 'draw') {
        onAddBox(current);
      } else {
        onSelect(null);
      }
    }
    setInteraction(null);
  }

  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (disabled || selectedIndex === null) return;
    const box = boxes[selectedIndex];
    if (!box) return;
    const step = event.shiftKey ? 10 : 1;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      onDeleteBox(selectedIndex);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onChangeBox(selectedIndex, moveBox(box, -step, 0, image.width, image.height));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onChangeBox(selectedIndex, moveBox(box, step, 0, image.width, image.height));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      onChangeBox(selectedIndex, moveBox(box, 0, -step, image.width, image.height));
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      onChangeBox(selectedIndex, moveBox(box, 0, step, image.width, image.height));
    }
  }

  const selectedBox = selectedIndex !== null ? boxes[selectedIndex] ?? null : null;

  return (
    <div className="st-checker st-editor-stage" data-testid="editor-stage">
      <div className="st-editor-frame">
        <RgbaCanvas
          image={image}
          label={`${label}, ${image.width} by ${image.height} pixels`}
          testId="editor-strip-canvas"
          className="st-editor-canvas"
        />
        <svg
          ref={svgRef}
          className={`st-editor-overlay${tool === 'draw' ? ' draw-mode' : ''}`}
          viewBox={`0 0 ${image.width} ${image.height}`}
          preserveAspectRatio="none"
          role="application"
          tabIndex={0}
          aria-label="Manual box overlay. Drag boxes to move, drag handles to resize, or drag empty space to draw a new box."
          data-testid="editor-overlay"
          data-tool={tool}
          onPointerDown={startDraw}
          onPointerMove={onPointerMove}
          onPointerUp={finishInteraction}
          onPointerCancel={finishInteraction}
          onKeyDown={onKeyDown}
        >
          {boxes.map((box, index) => {
            const selected = index === selectedIndex;
            const invalid = invalidIndexes.has(index);
            const labelX = Math.max(2, Math.min(image.width - badgeSize - 2, box.x + 3));
            const labelY = Math.max(2, Math.min(image.height - badgeSize - 2, box.y + 3));
            return (
              <g key={index} className="st-editor-box-group">
                <rect
                  x={box.x}
                  y={box.y}
                  width={Math.max(0, box.w)}
                  height={Math.max(0, box.h)}
                  vectorEffect="non-scaling-stroke"
                  className={`st-editor-box${selected ? ' selected' : ''}${invalid ? ' invalid' : ''}`}
                  data-testid={`editor-box-${index}`}
                  data-selected={selected ? 'true' : 'false'}
                  data-invalid={invalid ? 'true' : 'false'}
                  onPointerDown={(event) => startMove(event, index)}
                />
                <g className="st-editor-badge" pointerEvents="none">
                  <rect
                    x={labelX}
                    y={labelY}
                    width={badgeSize * 1.15}
                    height={badgeSize}
                    rx={Math.max(2, badgeSize * 0.2)}
                    className={selected ? 'selected' : invalid ? 'invalid' : ''}
                  />
                  <text
                    x={labelX + badgeSize * 0.575}
                    y={labelY + badgeSize * 0.72}
                    textAnchor="middle"
                    fontSize={badgeSize * 0.68}
                  >
                    {index + 1}
                  </text>
                </g>
              </g>
            );
          })}

          {interaction?.kind === 'draw' && (
            <rect
              x={interaction.current.x}
              y={interaction.current.y}
              width={interaction.current.w}
              height={interaction.current.h}
              vectorEffect="non-scaling-stroke"
              className="st-editor-box drawing"
              data-testid="editor-draw-preview"
            />
          )}

          {selectedBox && selectedIndex !== null && !disabled && tool === 'select' && (
            <g className="st-editor-handles" data-testid="editor-handles">
              {RESIZE_HANDLES.map((handle) => {
                const pos = handlePosition(selectedBox, handle);
                return (
                  <rect
                    key={handle}
                    x={pos.x - handleSize / 2}
                    y={pos.y - handleSize / 2}
                    width={handleSize}
                    height={handleSize}
                    vectorEffect="non-scaling-stroke"
                    className="st-editor-handle"
                    style={{ cursor: HANDLE_CURSORS[handle] }}
                    data-testid={`editor-handle-${handle}`}
                    onPointerDown={(event) => startResize(event, selectedIndex, handle)}
                  />
                );
              })}
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}
