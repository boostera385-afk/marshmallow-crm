/**
 * How a technician paid the business. This is a record only: the CRM never sends,
 * requests or collects money through these services.
 * Keep in step with the payment_method CHECKs in 20261231003200_payment_method.sql.
 */
export const PAYMENT_METHODS = ["zelle", "venmo", "cash_app", "other"] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  zelle: "Zelle",
  venmo: "Venmo",
  cash_app: "Cash App",
  other: "Other",
};

export const isPaymentMethod = (value: unknown): value is PaymentMethod =>
  PAYMENT_METHODS.includes(value as PaymentMethod);

/** Label for a saved value; null when nothing (or nothing known) was recorded. */
export const paymentMethodLabel = (value: unknown): string | null =>
  isPaymentMethod(value) ? PAYMENT_METHOD_LABELS[value] : null;

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export interface RecordedPayment {
  /** Formatted amount, or null when no payment amount was saved. */
  amount: string | null;
  method: PaymentMethod | null;
}

/**
 * The payment recorded on a Paid / Partial Paid lead; null for every other status.
 * Reads payment_amount only: the legacy `amount` column holds stale placeholder data.
 */
export function recordedPayment(
  lead: { status: string; payment_amount?: number | null; payment_method?: string | null } | null | undefined,
): RecordedPayment | null {
  if (!lead || (lead.status !== "paid" && lead.status !== "partial_paid")) return null;
  const amount = lead.payment_amount == null ? NaN : Number(lead.payment_amount);
  return {
    amount: Number.isFinite(amount) && amount > 0 ? usd.format(amount) : null,
    method: isPaymentMethod(lead.payment_method) ? lead.payment_method : null,
  };
}

const PAYMENT_ACTIVITY: Record<string, string> = {
  payment_recorded: "recorded a payment",
  payment_requested: "requested payment approval",
  payment_approved: "approved a payment",
  payment_rejected: "declined a payment request",
  payment_request_closed: "moved the lead on, closing its payment request",
};

/** "approved a payment for $350 by Zelle", or null when the action is not a payment one. */
export function paymentActivityText(action: string, details: Record<string, unknown> | null | undefined): string | null {
  const verb = PAYMENT_ACTIVITY[action];
  if (!verb) return null;
  const amount = details?.amount == null ? "" : ` for $${details.amount}`;
  const method = paymentMethodLabel(details?.payment_method);
  return `${verb}${amount}${method ? ` by ${method}` : ""}`;
}
