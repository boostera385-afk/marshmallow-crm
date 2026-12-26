import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Copy, Check } from 'lucide-react';
import { TechSeriesField } from '@/components/leads/TechSeries';
import { useTechSeries } from '@/hooks/useTechSeries';
import { toast } from 'sonner';
import type { Lead } from '@/types';
import { copyTextToClipboard } from '@/lib/lead-copy';
import { cn } from '@/lib/utils';
import { renderLeadTemplate, technicianMessageTemplate, useSavedTemplates } from '@/lib/message-templates';

interface Props {
  lead: Lead;
  /** The stored lead, when `lead` carries form edits. */
  savedLead?: Lead | null;
  onSeriesSaved?: (patch: Partial<Lead>) => void;
  className?: string;
}

export default function CopyLeadButton({ lead, savedLead, onSeriesSaved, className }: Props) {
  const [open, setOpen] = useState(false);
  const series = useTechSeries({ lead, savedLead, open, suggestNext: true });
  const customerNumber = series.value.replace(/^\s*#\s*/, '');
  const [copying, setCopying] = useState(false);
  const [referenceName, setReferenceName] = useState(lead.reference_name || '');
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  // Admin-edited wording from Settings > Templates; built-in text until it loads or if it cannot be read.
  const { data: savedTemplates } = useSavedTemplates(open);

  const generateText = () =>
    renderLeadTemplate(technicianMessageTemplate(lead, savedTemplates), lead, {
      customer_number: customerNumber,
      reference_name: referenceName,
    });

  useEffect(() => {
    if (open) setMessage(generateText());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerNumber, referenceName, open, lead.id, savedTemplates]);

  const handleCopy = async () => {
    if (copying || series.blocked) return;
    setCopying(true);
    try {
      try {
        await copyTextToClipboard(message || generateText());
      } catch {
        toast.error('Could not copy the message. Nothing was saved.');
        return;
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      if (!series.willSave) {
        toast.success('Technician message copied to clipboard');
        return;
      }
      const saved = await series.save();
      if (saved) {
        onSeriesSaved?.({ tech_series_number: saved.tech_series_number, tech_message_schedule: saved.tech_message_schedule });
      }
    } finally {
      setCopying(false);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className={cn("gap-1.5 text-[11px]", className)}
        onClick={() => {
          setOpen(true);
          setMessage(generateText());
        }}
      >
        <Copy className="h-3 w-3" />
        Copy Technician Message
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">Copy Technician Message</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <TechSeriesField id="technician-customer-number" value={series.value} onChange={series.setValue} hint={series.hint} warn={series.warn} />
            <div className="space-y-1.5">
              <Label className="text-[11px] font-medium text-muted-foreground/60">Reference Name (manual)</Label>
              <Input
                value={referenceName}
                onChange={e => setReferenceName(e.target.value)}
                placeholder="Reference person name..."
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-[11px] font-medium text-muted-foreground/60">Preview message</Label>
              <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={10} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Close</Button>
            <Button onClick={handleCopy} disabled={copying || series.blocked} className="gap-1.5">
              {copied ? <><Check className="h-3.5 w-3.5" /> Copied!</> : <><Copy className="h-3.5 w-3.5" /> {series.willSave ? 'Copy & save #' : 'Copy to Clipboard'}</>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
