import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CopyValueButton from "./CopyValueButton";

const mocks = vi.hoisted(() => ({ copy: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/lead-copy", () => ({ copyTextToClipboard: mocks.copy }));
vi.mock("sonner", () => ({ toast: { success: mocks.success, error: mocks.error } }));

describe("CopyValueButton", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.copy.mockResolvedValue(undefined);
  });

  it("copies only the lead ID and does not open the card behind it", async () => {
    const onCardClick = vi.fn();
    render(<div onClick={onCardClick}><CopyValueButton value=" LD-TEST01 " label="Lead ID" /></div>);
    fireEvent.click(screen.getByRole("button", { name: "Copy Lead ID" }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("Lead ID copied"));
    expect(mocks.copy).toHaveBeenCalledExactlyOnceWith("LD-TEST01");
    expect(onCardClick).not.toHaveBeenCalled();
  });

  it("reports a failed copy instead of claiming success", async () => {
    mocks.copy.mockRejectedValue(new Error("blocked"));
    render(<CopyValueButton value="LD-TEST01" label="Lead ID" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy Lead ID" }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("Could not copy Lead ID"));
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it("renders nothing when there is no value", () => {
    render(<CopyValueButton value={null} label="Lead ID" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
