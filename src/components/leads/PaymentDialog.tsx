import { useEffect, useRef, useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { DollarSign, Upload } from 'lucide-react';
import { PAYMENT_REQUEST_TYPE_LABELS, type PaymentRequestType } from '@/lib/payment-requests';
import type { PaymentMethod } from '@/lib/payment-methods';
import { PaymentMethodPicker, PaymentMethodTag } from '@/components/payments/PaymentMethod';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (amount: number, screenshotFile: File | null, comment: string | undefined, operationId: string, paymentMethod: PaymentMethod) => void | Promise<void>;
  loading?: boolean;
  mode?: 'direct' | 'request';
  /** Which outcome this dialog is recording/requesting. Defaults to 'paid'. */
  requestType?: PaymentRequestType;
  /** Direct mode only: let the Admin pick Paid or Partial Paid before confirming. */
  allowTypeChoice?: boolean;
  onRequestTypeChange?: (requestType: PaymentRequestType) => void;
  /**
   * Direct mode only: the lead's pending payment request. The dialog then approves
   * that request with its own amount and type instead of recording a new payment.
   */
  approvalRequest?: { amount: number; paymentMethod?: PaymentMethod | null; requestType: PaymentRequestType; requesterName?: string | null } | null;
}

const TYPE_CHOICES: PaymentRequestType[] = ['paid', 'partial_paid'];

export default function PaymentDialog({
  open, onOpenChange, onConfirm, loading, mode = 'direct', requestType = 'paid', allowTypeChoice = false, onRequestTypeChange,
  approvalRequest = null,
}: Props) {
  const isRequest = mode === 'request';
  const approval = isRequest ? null : approvalRequest;
  const approving = approval != null;
  const shownType = approval ? approval.requestType : requestType;
  const isPartial = shownType === 'partial_paid';
  const typeLabel = PAYMENT_REQUEST_TYPE_LABELS[shownType];
  const [amount, setAmount] = useState('');
  const [chosenMethod, setChosenMethod] = useState<PaymentMethod | null>(null);
  // A request's own saved method always wins; older requests have none, so the Admin picks it.
  const method = approval?.paymentMethod ?? chosenMethod;
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const operationId = useRef<string | null>(null);
  const saving = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const busy = loading || submitting;

  // A failed save leaves the dialog open: keep its amount/evidence for retry.
  // Only an acknowledged save or an explicit close discards the draft.
  useEffect(() => {
    if (open) return;
    setAmount('');
    setChosenMethod(null);
    setFile(null);
    setPreview(null);
    setComment('');
    operationId.current = null;
  }, [open]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] || null;
    setFile(f);
    if (f) {
      const reader = new FileReader();
      reader.onload = () => setPreview(reader.result as string);
      reader.readAsDataURL(f);
    } else {
      setPreview(null);
    }
  };

  const handleConfirm = async () => {
    const parsedAmount = approval ? approval.amount : Number(amount);
    if (saving.current || busy || !Number.isFinite(parsedAmount) || parsedAmount <= 0 || !method) return;
    saving.current = true;
    setSubmitting(true);
    operationId.current ??= crypto.randomUUID();
    try {
      await onConfirm(parsedAmount, file, comment.trim() || undefined, operationId.current, method);
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving.current && !busy) onOpenChange(next); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-[hsl(var(--success)/0.08)] flex items-center justify-center">
              <DollarSign className="h-4 w-4 text-[hsl(var(--success))]" />
            </div>
            {isRequest ? `Request ${typeLabel} Approval` : approving ? `Approve ${typeLabel} Request` : `${typeLabel} Confirmation`}
          </DialogTitle>
          <DialogDescription>
            {isRequest
              ? `This lead will move to Payment Approval Pending until an Admin approves it as ${typeLabel}.`
              : approval
                ? `${approval.requesterName || 'A Processor'} requested ${typeLabel} for this lead. Approving marks it ${typeLabel} with the requested amount.`
                : 'Enter the payment amount and how the technician paid. A screenshot is optional.'}
            {' This only records the payment; no money is sent from the CRM.'}
          </DialogDescription>
        </DialogHeader>

        {approval ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-border/50 bg-muted/[0.16] p-3">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Requested amount</p>
              <p className="mt-1 text-lg font-semibold text-emerald-600" aria-label="Requested amount">${approval.amount.toFixed(2)}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">To change the amount, decline the request in Payment Requests and record the payment again.</p>
              {approval.paymentMethod && <PaymentMethodTag method={approval.paymentMethod} className="mt-2" />}
            </div>
            {!approval.paymentMethod && <PaymentMethodPicker value={chosenMethod} onChange={setChosenMethod} disabled={busy} />}
          </div>
        ) : (
        <div className="space-y-4 py-2">
          {!isRequest && allowTypeChoice && onRequestTypeChange && (
            <div className="space-y-2">
              <Label id="payment-type-label" className="text-[11px] font-medium text-muted-foreground/60">Status *</Label>
              <RadioGroup
                aria-labelledby="payment-type-label"
                value={requestType}
                disabled={busy}
                onValueChange={(value) => onRequestTypeChange(value as PaymentRequestType)}
                className="grid grid-cols-2 gap-2"
              >
                {TYPE_CHOICES.map((type) => (
                  <Label
                    key={type}
                    htmlFor={`payment-type-${type}`}
                    className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-[13px] font-medium transition-colors ${
                      requestType === type
                        ? type === 'partial_paid'
                          ? 'border-yellow-500/50 bg-yellow-400/15 text-yellow-800 dark:text-yellow-300'
                          : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-border/50 hover:border-border'
                    }`}
                  >
                    <RadioGroupItem id={`payment-type-${type}`} value={type} />
                    {PAYMENT_REQUEST_TYPE_LABELS[type]}
                  </Label>
                ))}
              </RadioGroup>
            </div>
          )}
          <div className="space-y-2">
            <Label className="text-[11px] font-medium text-muted-foreground/60">
              {isPartial ? 'Partial Amount Paid *' : 'Amount Paid *'}
            </Label>
            <div className="relative">
              <DollarSign className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground/40" />
              <Input
                aria-label={isPartial ? 'Partial Amount Paid' : 'Amount Paid'}
                disabled={busy}
                type="number"
                step="0.01"
                min="0"
                value={amount}
                onChange={e => setAmount(e.target.value)}
                placeholder="0.00"
                className="pl-9"
                autoFocus
              />
            </div>
          </div>

          <PaymentMethodPicker value={chosenMethod} onChange={setChosenMethod} disabled={busy} />

          <div className="space-y-2">
            <Label className="text-[11px] font-medium text-muted-foreground/60">Payment Screenshot</Label>
            <div className="border-2 border-dashed border-border/40 rounded-xl p-4 text-center transition-colors hover:border-border/60">
              {preview ? (
                <div className="space-y-2">
                  <img src={preview} alt="Payment screenshot" className="max-h-40 mx-auto rounded-lg" />
                  <Button disabled={busy} variant="ghost" size="sm" onClick={() => { setFile(null); setPreview(null); }}>
                    Remove
                  </Button>
                </div>
              ) : (
                <label className="cursor-pointer flex flex-col items-center gap-2 text-muted-foreground hover:text-foreground transition-colors">
                  <div className="w-10 h-10 rounded-xl bg-muted/50 flex items-center justify-center">
                    <Upload className="h-5 w-5" />
                  </div>
                  <span className="text-[13px] font-medium">Click to upload screenshot</span>
                  <span className="text-[10px] text-muted-foreground/50">PNG, JPG up to 5MB</span>
                  <input aria-label="Payment Screenshot" disabled={busy} type="file" accept="image/*" className="hidden" onChange={handleFileChange} />
                </label>
              )}
            </div>
          </div>
          {isRequest && (
            <div className="space-y-2">
              <Label className="text-[11px] font-medium text-muted-foreground/60">Comment (optional)</Label>
              <Textarea
                disabled={busy}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Add any context for the Admin reviewing this request..."
                rows={3}
              />
            </div>
          )}
        </div>
        )}

        <DialogFooter>
          <Button disabled={busy} variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={handleConfirm}
            disabled={busy || !method || (!approving && (!amount || !Number.isFinite(Number(amount)) || Number(amount) <= 0))}
            className="bg-[hsl(var(--success))] hover:bg-[hsl(var(--success)/0.9)] text-[hsl(var(--success-foreground))]"
          >
            {busy ? 'Saving...' : isRequest ? 'Send request' : approving ? `Approve & mark ${typeLabel}` : `Confirm ${typeLabel}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
