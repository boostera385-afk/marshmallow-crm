import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DragScrollArea } from "./DragScrollArea";

// jsdom 20 has no PointerEvent, so fireEvent would drop pointerType/pointerId/clientX.
if (typeof window.PointerEvent === "undefined") {
  class PointerEventStub extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "";
    }
  }
  window.PointerEvent = PointerEventStub as unknown as typeof PointerEvent;
}

afterEach(cleanup);

/** jsdom has no layout: give the scroller a size so edges and scrolling are real numbers. */
function setup() {
  const onJob = vi.fn();
  const utils = render(
    <DragScrollArea label="timeline">
      <div style={{ width: 2000 }}>
        <button type="button" onClick={onJob}>Job</button>
      </div>
    </DragScrollArea>,
  );
  const scroller = utils.container.querySelector(".overflow-x-auto") as HTMLDivElement;
  Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 500 });
  Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 2000 });
  scroller.scrollLeft = 300;
  scroller.scrollBy = vi.fn();
  fireEvent.scroll(scroller);
  return { scroller, onJob, job: screen.getByRole("button", { name: "Job" }) };
}

const mouse = { pointerType: "mouse", pointerId: 1, button: 0 };

describe("DragScrollArea", () => {
  it("moves the view left and right when dragged with the mouse", () => {
    const { scroller } = setup();
    expect(scroller).toHaveClass("cursor-grab");

    fireEvent.pointerDown(scroller, { ...mouse, clientX: 400 });
    fireEvent.pointerMove(scroller, { ...mouse, clientX: 300 });
    expect(scroller.scrollLeft).toBe(400);
    expect(scroller).toHaveClass("cursor-grabbing");

    fireEvent.pointerMove(scroller, { ...mouse, clientX: 550 });
    expect(scroller.scrollLeft).toBe(150);
    fireEvent.pointerUp(scroller, { ...mouse, clientX: 550 });
    expect(scroller).toHaveClass("cursor-grab");
  });

  it("keeps a plain click working and ignores tiny movements", () => {
    const { scroller, job, onJob } = setup();
    fireEvent.pointerDown(job, { ...mouse, clientX: 400 });
    fireEvent.pointerMove(job, { ...mouse, clientX: 402 });
    fireEvent.pointerUp(job, { ...mouse, clientX: 402 });
    fireEvent.click(job);
    expect(onJob).toHaveBeenCalledTimes(1);
    expect(scroller.scrollLeft).toBe(300);
  });

  it("does not open the job a drag started on", () => {
    const { job, onJob } = setup();
    fireEvent.pointerDown(job, { ...mouse, clientX: 400 });
    fireEvent.pointerMove(job, { ...mouse, clientX: 300 });
    fireEvent.pointerUp(job, { ...mouse, clientX: 300 });
    fireEvent.click(job);
    expect(onJob).not.toHaveBeenCalled();
    // The next real click works again.
    fireEvent.click(job);
    expect(onJob).toHaveBeenCalledTimes(1);
  });

  it("leaves touch to native swipe scrolling", () => {
    const { scroller } = setup();
    fireEvent.pointerDown(scroller, { pointerType: "touch", pointerId: 2, button: 0, clientX: 400 });
    fireEvent.pointerMove(scroller, { pointerType: "touch", pointerId: 2, clientX: 200 });
    expect(scroller.scrollLeft).toBe(300);
  });

  it("moves earlier and later with the buttons", () => {
    const { scroller } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Scroll timeline later" }));
    expect(scroller.scrollBy).toHaveBeenLastCalledWith({ left: 250, behavior: "smooth" });
    fireEvent.click(screen.getByRole("button", { name: "Scroll timeline earlier" }));
    expect(scroller.scrollBy).toHaveBeenLastCalledWith({ left: -250, behavior: "smooth" });
  });

  it("disables the button for an end the view is already at", () => {
    const { scroller } = setup();
    scroller.scrollLeft = 0;
    fireEvent.scroll(scroller);
    expect(screen.getByRole("button", { name: "Scroll timeline earlier" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Scroll timeline later" })).toBeEnabled();
    scroller.scrollLeft = 1500;
    fireEvent.scroll(scroller);
    expect(screen.getByRole("button", { name: "Scroll timeline later" })).toBeDisabled();
  });
});
