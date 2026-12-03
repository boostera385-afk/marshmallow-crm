import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import QuoTag from "./QuoTag";

describe("QuoTag", () => {
  it("opens the lead's source chat in a new tab", () => {
    render(<QuoTag href="https://my.quo.com/inbox/abc" />);
    const link = screen.getByRole("link", { name: "QUO" });
    expect(link).toHaveAttribute("href", "https://my.quo.com/inbox/abc");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("lets the lead card stop the click from reaching the card", () => {
    const onCardClick = vi.fn();
    render(
      <div onClick={onCardClick}>
        <QuoTag href="#chat" onClick={(event) => event.stopPropagation()} />
      </div>,
    );
    fireEvent.click(screen.getByRole("link", { name: "QUO" }));
    expect(onCardClick).not.toHaveBeenCalled();
  });

  it("uses Quo's black and citric yellow with no per-theme override", () => {
    render(<QuoTag href="#chat" size="md" />);
    const link = screen.getByRole("link", { name: "QUO" });
    expect(link).toHaveClass("bg-black", "text-[#EDFC47]");
    expect(link.className).not.toContain("dark:");
  });
});
