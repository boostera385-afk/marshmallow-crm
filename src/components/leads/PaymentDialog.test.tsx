import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PaymentDialog from "./PaymentDialog";

afterEach(cleanup);

describe("payment confirmation outcomes", () => {
  for (const requestType of ["paid", "partial_paid"] as const) {
    const label = requestType === "paid" ? "Paid" : "Partial Paid";
    it(`requires a positive amount and sends ${label} approval context`, () => {
      const onConfirm = vi.fn();
      render(<PaymentDialog open onOpenChange={vi.fn()} onConfirm={onConfirm} mode="request" requestType={requestType} />);
      expect(screen.getByRole("dialog", { name: `Request ${label} Approval` })).toBeInTheDocument();
      const submit = screen.getByRole("button", { name: "Send request" });
      expect(submit).toBeDisabled();
      fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "0" } });
      expect(submit).toBeDisabled();
      fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "25.50" } });
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Deposit received  " } });
      fireEvent.click(submit);
      expect(onConfirm).toHaveBeenCalledExactlyOnceWith(25.5, null, "Deposit received", expect.any(String));
      expect(screen.getByRole("spinbutton")).toHaveValue(25.5);
      expect(screen.getByRole("textbox")).toHaveValue("  Deposit received  ");
    });

    it(`shows the Admin's direct ${label} confirmation without request comments`, () => {
      const onConfirm = vi.fn();
      render(<PaymentDialog open onOpenChange={vi.fn()} onConfirm={onConfirm} requestType={requestType} />);
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "50" } });
      fireEvent.click(screen.getByRole("button", { name: `Confirm ${label}` }));
      expect(onConfirm).toHaveBeenCalledExactlyOnceWith(50, null, undefined, expect.any(String));
    });
  }

  it("lets the Admin switch a Paid confirmation to Partial Paid", () => {
    const onRequestTypeChange = vi.fn();
    const { rerender } = render(
      <PaymentDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} requestType="paid" allowTypeChoice onRequestTypeChange={onRequestTypeChange} />,
    );
    const group = screen.getByRole("radiogroup", { name: "Status *" });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Paid" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Partial Paid" }));
    expect(onRequestTypeChange).toHaveBeenCalledExactlyOnceWith("partial_paid");

    const onConfirm = vi.fn();
    rerender(
      <PaymentDialog open onOpenChange={vi.fn()} onConfirm={onConfirm} requestType="partial_paid" allowTypeChoice onRequestTypeChange={onRequestTypeChange} />,
    );
    expect(screen.getByRole("radio", { name: "Partial Paid" })).toBeChecked();
    expect(screen.getByRole("dialog", { name: "Partial Paid Confirmation" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm Partial Paid" }));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(40, null, undefined, expect.any(String));
  });

  it("shows no status choice unless allowed, and never in request mode", () => {
    const { rerender } = render(<PaymentDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} onRequestTypeChange={vi.fn()} />);
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    rerender(<PaymentDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} mode="request" allowTypeChoice onRequestTypeChange={vi.fn()} />);
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });

  it("disables submission while saving", () => {
    render(<PaymentDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} loading requestType="partial_paid" mode="request" />);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "50" } });
    expect(screen.getByRole("button", { name: "Saving..." })).toBeDisabled();
  });

  it("clears the draft only when the dialog closes", () => {
    const props = { onOpenChange: vi.fn(), onConfirm: vi.fn(), mode: "request" as const };
    const { rerender } = render(<PaymentDialog {...props} open />);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "25" } });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Deposit" } });
    rerender(<PaymentDialog {...props} open={false} />);
    rerender(<PaymentDialog {...props} open />);
    expect(screen.getByRole("spinbutton")).toHaveValue(null);
    expect(screen.getByRole("textbox")).toHaveValue("");
  });
});

describe("approving a pending payment request", () => {
  const approvalRequest = { amount: 200, requestType: "paid" as const, requesterName: "Rayan S" };

  it("shows the requested amount and approves with it, with no amount to type", () => {
    const onConfirm = vi.fn();
    render(<PaymentDialog open onOpenChange={vi.fn()} onConfirm={onConfirm} requestType="paid" approvalRequest={approvalRequest} />);
    expect(screen.getByRole("dialog", { name: "Approve Paid Request" })).toBeInTheDocument();
    expect(screen.getByText(/Rayan S requested Paid/)).toBeInTheDocument();
    expect(screen.getByLabelText("Requested amount")).toHaveTextContent("$200.00");
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve & mark Paid" }));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(200, null, undefined, expect.any(String));
  });

  it("uses the request's own type, even when the Admin picked the other one", () => {
    render(
      <PaymentDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} requestType="paid" allowTypeChoice onRequestTypeChange={vi.fn()}
        approvalRequest={{ amount: 80, requestType: "partial_paid", requesterName: null }} />,
    );
    expect(screen.getByRole("dialog", { name: "Approve Partial Paid Request" })).toBeInTheDocument();
    expect(screen.getByText(/A Processor requested Partial Paid/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve & mark Partial Paid" })).toBeEnabled();
  });

  it("ignores an approval request in Processor request mode", () => {
    render(<PaymentDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} mode="request" approvalRequest={approvalRequest} />);
    expect(screen.getByRole("dialog", { name: "Request Paid Approval" })).toBeInTheDocument();
    expect(screen.getByRole("spinbutton")).toBeInTheDocument();
  });
});
