import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { CaptionStyle } from "../domain";

type Cell = Pick<CaptionStyle, "position" | "align">;
type Drag = { id: string; pointer: number; x: number; y: number };
export type PositionChange = (id: string, position: Cell["position"], align: Cell["align"]) => void;
const positions = ["top", "middle", "bottom"] as const;
const alignments = ["left", "center", "right"] as const;
export const placementCells = positions.flatMap(position => alignments.map(align => ({ position, align })));

export function placementAt(start: { x: number; y: number }, x: number, y: number,
  bounds: Pick<DOMRect, "left" | "top" | "width" | "height">): Cell | null {
  if (Math.hypot(x - start.x, y - start.y) < 5) return null;
  const along = (x - bounds.left) / bounds.width, down = (y - bounds.top) / bounds.height;
  if (!(along >= 0 && along < 1 && down >= 0 && down < 1)) return null;
  return placementCells[Math.floor(down * 3) * 3 + Math.floor(along * 3)]!;
}

/** Capture on the stage: the caption itself remounts when changing bands. */
export function useCaptionPlacement(id: string | undefined, original: Cell | undefined, change?: PositionChange) {
  const drag = useRef<Drag | null>(null);
  const [cell, setCell] = useState<Cell | null>(null);
  function cancel() { drag.current = null; setCell(null); }
  useEffect(() => {
    cancel();
    if (!id) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && drag.current) {
        event.preventDefault(); event.stopPropagation(); cancel();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [id]);

  function destination(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!id || !start || id !== start.id || start.pointer !== event.pointerId) return null;
    return placementAt(start, event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
  }
  const events = {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (!id || !change || !event.isPrimary || event.button !== 0 || drag.current) return;
      const caption = (event.target as Element).closest<HTMLElement>("[data-drag-caption]");
      if (caption?.dataset.captionId !== id) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY };
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      if (drag.current?.pointer === event.pointerId) setCell(destination(event));
    },
    onPointerUp(event: PointerEvent<HTMLDivElement>) {
      if (drag.current?.pointer !== event.pointerId) return;
      const target = destination(event);
      cancel();
      if (id && target && (target.position !== original?.position || target.align !== original.align))
        change?.(id, target.position, target.align);
    },
    onLostPointerCapture: cancel,
    onPointerCancel: cancel,
  };
  return { events, cell: id && drag.current?.id === id ? cell : null };
}
