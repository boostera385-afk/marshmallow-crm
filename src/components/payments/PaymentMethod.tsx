import { useId } from "react";
import { Wallet } from "lucide-react";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  PAYMENT_METHODS, PAYMENT_METHOD_LABELS, type PaymentMethod, type RecordedPayment,
} from "@/lib/payment-methods";
import { cn } from "@/lib/utils";

/** Decorative: always pair it with the method's name (visible or in an aria-label). */
export function PaymentMethodLogo({ method, className }: { method: PaymentMethod; className?: string }) {
  const size = cn("h-5 w-5 shrink-0", className);
  if (method === "other") {
    return (
      <span aria-hidden="true" className={cn("inline-flex items-center justify-center rounded-[25%] bg-muted-foreground text-background", size)}>
        <Wallet className="h-[62%] w-[62%]" />
      </span>
    );
  }
  // Brand colours are fixed on purpose, so the logos look the same in both themes.
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={size}>
      {method === "zelle" && (
        <>
          <rect width="24" height="24" rx="5.5" fill="#8F10DE" />
          <path fill="#fff" d="M10.8 3.4h2.4V6h3.9v2.9l-5.4 6.3h5.4V18h-3.9v2.6h-2.4V18H6.9v-2.9l5.4-6.3H6.9V6h3.9z" />
        </>
      )}
      {method === "venmo" && (
        <>
          <rect width="24" height="24" rx="5.5" fill="#008CFF" />
          <path fill="#fff" d="M17.4 4.8c.5.8.7 1.7.7 2.8 0 3.5-3 8-5.4 11.2H7.2L5 5.7l4.8-.5 1.2 9.4c1.1-1.8 2.4-4.6 2.4-6.5 0-1-.2-1.7-.4-2.3z" />
        </>
      )}
      {method === "cash_app" && (
        <>
          <rect width="24" height="24" rx="5.5" fill="#00D632" />
          <path fill="none" stroke="#fff" strokeWidth="2.4" d="M16 8.7c-.9-.9-2.2-1.5-3.6-1.5-1.8 0-3 .9-3 2.2 0 3.2 6.6 1.7 6.6 5.1 0 1.5-1.4 2.4-3.3 2.4-1.6 0-3.1-.6-4.2-1.7M13.2 4.1l-.7 3.1M11.8 16.9l-.7 3.1" />
        </>
      )}
    </svg>
  );
}

/** Logo plus name, or a plain "Method not recorded" for payments saved before this existed. */
export function PaymentMethodTag({ method, className }: { method: PaymentMethod | null | undefined; className?: string }) {
  if (!method) return <span className={cn("text-xs text-muted-foreground", className)}>Method not recorded</span>;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm font-medium text-foreground", className)}>
      <PaymentMethodLogo method={method} />
      {PAYMENT_METHOD_LABELS[method]}
    </span>
  );
}

/** Compact amount + logo for the lead card. */
export function PaymentChip({ payment }: { payment: RecordedPayment }) {
  if (!payment.amount) return null;
  const method = payment.method ? PAYMENT_METHOD_LABELS[payment.method] : "method not recorded";
  return (
    <span
      role="img"
      aria-label={`Payment ${payment.amount}, ${method}`}
      title={`${payment.amount} · ${method}`}
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[12px] font-bold tabular-nums text-emerald-700 dark:text-emerald-300"
    >
      {payment.amount}
      {payment.method && <PaymentMethodLogo method={payment.method} className="h-4 w-4" />}
    </span>
  );
}

/** Read-only payment block for the lead page and drawer. */
export function RecordedPaymentBox({ payment, className }: { payment: RecordedPayment; className?: string }) {
  return (
    <div role="group" aria-label="Recorded payment" className={cn("rounded-2xl border border-border/50 bg-muted/[0.16] p-3", className)}>
      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Recorded payment</p>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={payment.amount ? "text-lg font-semibold tabular-nums text-emerald-600" : "text-sm text-muted-foreground"}>
          {payment.amount ?? "Amount not recorded"}
        </span>
        <PaymentMethodTag method={payment.method} />
      </div>
    </div>
  );
}

interface PickerProps {
  value: PaymentMethod | null;
  onChange: (method: PaymentMethod) => void;
  disabled?: boolean;
}

export function PaymentMethodPicker({ value, onChange, disabled }: PickerProps) {
  const id = useId();
  return (
    <div className="space-y-2">
      <Label id={`${id}-label`} className="text-[11px] font-medium text-muted-foreground">How did the technician pay? *</Label>
      <RadioGroup
        aria-labelledby={`${id}-label`}
        aria-required="true"
        value={value ?? ""}
        disabled={disabled}
        onValueChange={(next) => onChange(next as PaymentMethod)}
        className="grid grid-cols-2 gap-2"
      >
        {PAYMENT_METHODS.map((method) => (
          <Label
            key={method}
            htmlFor={`${id}-${method}`}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-[13px] font-medium transition-colors",
              value === method ? "border-emerald-500/50 bg-emerald-500/10" : "border-border/50 hover:border-border",
            )}
          >
            <RadioGroupItem id={`${id}-${method}`} value={method} />
            <PaymentMethodLogo method={method} />
            {PAYMENT_METHOD_LABELS[method]}
          </Label>
        ))}
      </RadioGroup>
    </div>
  );
}
