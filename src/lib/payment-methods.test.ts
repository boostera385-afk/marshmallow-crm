import { describe, expect, it } from "vitest";
import { isPaymentMethod, paymentActivityText, paymentMethodLabel, recordedPayment } from "./payment-methods";

describe("payment methods", () => {
  it.each([["zelle", "Zelle"], ["venmo", "Venmo"], ["cash_app", "Cash App"], ["other", "Other"]])("labels %s", (value, label) => {
    expect(isPaymentMethod(value)).toBe(true);
    expect(paymentMethodLabel(value)).toBe(label);
  });
  it.each([null, undefined, "", "cash", "ZELLE"])("never guesses a method for %s", (value) => {
    expect(paymentMethodLabel(value)).toBeNull();
  });
});

describe("recorded payment on a lead", () => {
  it.each(["paid", "partial_paid"])("shows the saved amount and method for %s", (status) => {
    expect(recordedPayment({ status, payment_amount: 1350.5, payment_method: "venmo" })).toEqual({ amount: "$1,350.50", method: "venmo" });
  });
  it("reports missing details as missing", () => {
    expect(recordedPayment({ status: "paid", payment_amount: null, payment_method: null })).toEqual({ amount: null, method: null });
    expect(recordedPayment({ status: "paid", payment_amount: 0, payment_method: "cash" })).toEqual({ amount: null, method: null });
  });
  it.each(["payment_requested", "job_done", "urgent_job"])("shows nothing for %s", (status) => {
    expect(recordedPayment({ status, payment_amount: 50, payment_method: "zelle" })).toBeNull();
  });
  it("handles a lead that has not loaded", () => expect(recordedPayment(null)).toBeNull());
});

describe("payment activity text", () => {
  it.each([
    ["payment_recorded", "recorded a payment for $350 by Zelle"],
    ["payment_requested", "requested payment approval for $350 by Zelle"],
    ["payment_approved", "approved a payment for $350 by Zelle"],
    ["payment_request_closed", "moved the lead on, closing its payment request for $350 by Zelle"],
    ["payment_rejected", "declined a payment request for $350 by Zelle"],
  ])("describes %s", (action, text) => {
    expect(paymentActivityText(action, { amount: 350, payment_method: "zelle" })).toBe(text);
  });
  it("omits details older entries never had, and ignores other actions", () => {
    expect(paymentActivityText("payment_recorded", { amount: 20 })).toBe("recorded a payment for $20");
    expect(paymentActivityText("payment_recorded", null)).toBe("recorded a payment");
    expect(paymentActivityText("note_added", { amount: 20 })).toBeNull();
  });
});
