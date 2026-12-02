import type { KeyboardEvent, PointerEvent } from "react";
import { useRef } from "react";

/** The smallest and largest share either side of a split may take. */
const MIN = 0.15;
const MAX = 0.85;
/** Share moved by one arrow key press. */
const STEP = 0.02;

export const clampSplit = (share: number): number =>
  Math.min(MAX, Math.max(MIN, share));

/**
 * A draggable boundary between its previous and next sibling: `value` is the share of their combined
 * size the previous one takes. Arrow keys move it, Home/End go to the limits, a double click restores
 * `initial`.
 */
export function Splitter({
  orientation,
  value,
  initial,
  onChange,
  label,
  controls,
}: {
  /** `vertical` divides left from right; `horizontal` divides top from bottom. */
  orientation: "vertical" | "horizontal";
  value: number;
  initial: number;
  onChange: (share: number) => void;
  label: string;
  /** Id of the element before it, the one `value` sizes. */
  controls: string;
}) {
  const vertical = orientation === "vertical";
  /** The siblings' combined extent along the drag axis, and the grab point's distance from the bar's centre. */
  const drag = useRef<{ start: number; size: number; offset: number }>(
    undefined,
  );
  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const bar = event.currentTarget;
    const before = bar.previousElementSibling?.getBoundingClientRect();
    const after = bar.nextElementSibling?.getBoundingClientRect();
    if (!before || !after) return;
    event.preventDefault();
    bar.setPointerCapture(event.pointerId);
    const own = bar.getBoundingClientRect();
    const thickness = vertical ? own.width : own.height;
    const start = vertical ? before.left : before.top;
    const end = vertical ? after.right : after.bottom;
    const centre = (vertical ? own.left : own.top) + thickness / 2;
    drag.current = {
      start: start + thickness / 2,
      size: end - start - thickness,
      offset: (vertical ? event.clientX : event.clientY) - centre,
    };
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    const at = (vertical ? event.clientX : event.clientY) - current.offset;
    onChange(clampSplit((at - current.start) / current.size));
  };
  const endDrag = () => {
    drag.current = undefined;
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const next =
      event.key === (vertical ? "ArrowLeft" : "ArrowUp")
        ? value - STEP
        : event.key === (vertical ? "ArrowRight" : "ArrowDown")
          ? value + STEP
          : event.key === "Home"
            ? MIN
            : event.key === "End"
              ? MAX
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    onChange(clampSplit(next));
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable window splitter; <hr> cannot take focus or pointer drags.
    <div
      role="separator"
      tabIndex={0}
      className="splitter"
      aria-orientation={orientation}
      aria-label={label}
      aria-controls={controls}
      aria-valuemin={MIN * 100}
      aria-valuemax={MAX * 100}
      aria-valuenow={Math.round(value * 100)}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={key}
      onDoubleClick={() => onChange(initial)}
    />
  );
}
