import { useCallback, useEffect, useRef, useState, type ReactNode, type PointerEvent, type MouseEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/** Movement (px) before a press becomes a drag, so ordinary clicks still work. */
export const DRAG_THRESHOLD_PX = 5;

interface DragScrollAreaProps {
  children: ReactNode;
  className?: string;
  /** Names the area for the scroll buttons, e.g. "timeline". */
  label: string;
}

/**
 * Horizontal scroller that can also be moved by dragging with the mouse (hand
 * cursor), with ◀ ▶ buttons for keyboard and button users. Touch keeps native
 * swipe; the scrollbar and wheel/trackpad scrolling still work. A drag never
 * triggers the click of whatever it started on.
 */
export function DragScrollArea({ children, className, label }: DragScrollAreaProps) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number; id: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [edges, setEdges] = useState({ start: true, end: true });

  const updateEdges = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft <= 0;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);

  useEffect(() => {
    updateEdges();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateEdges);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateEdges]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || event.button !== 0 || !ref.current) return;
    suppressClick.current = false;
    drag.current = { x: event.clientX, left: ref.current.scrollLeft, id: event.pointerId, moved: false };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    const el = ref.current;
    if (!state || !el || event.pointerId !== state.id) return;
    const dx = event.clientX - state.x;
    if (!state.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD_PX) return;
      state.moved = true;
      setDragging(true);
      el.setPointerCapture?.(event.pointerId);
    }
    el.scrollLeft = state.left - dx;
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || event.pointerId !== state.id) return;
    if (state.moved) {
      suppressClick.current = true;
      ref.current?.releasePointerCapture?.(event.pointerId);
    }
    drag.current = null;
    setDragging(false);
  };

  // The click that follows a drag must not open the job the drag started on.
  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const scrollByPage = (direction: -1 | 1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.max(el.clientWidth / 2, 120), behavior: "smooth" });
  };

  const buttonClass =
    "absolute top-3 z-10 flex h-8 w-8 items-center justify-center rounded-full border border-border/60 bg-card/90 text-muted-foreground shadow-sm backdrop-blur transition-opacity hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30";

  return (
    <div className="relative">
      <button type="button" aria-label={`Scroll ${label} earlier`} className={cn(buttonClass, "right-12")} disabled={edges.start} onClick={() => scrollByPage(-1)}>
        <ChevronLeft className="h-4 w-4" />
      </button>
      <div
        ref={ref}
        data-dragging={dragging || undefined}
        className={cn("overflow-x-auto", dragging ? "cursor-grabbing select-none" : "cursor-grab", className)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClickCapture={onClickCapture}
        onScroll={updateEdges}
      >
        {children}
      </div>
      <button type="button" aria-label={`Scroll ${label} later`} className={cn(buttonClass, "right-2")} disabled={edges.end} onClick={() => scrollByPage(1)}>
        <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}
