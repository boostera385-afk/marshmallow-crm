import { useState } from "react";
import { Info } from "lucide-react";
import { TableHead } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** A right-aligned column heading that explains its formula on hover, keyboard focus or tap. */
export function FormulaHead({ label, formula }: { label: string; formula: string }) {
  const [open, setOpen] = useState(false);
  return (
    <TableHead className={cn("p-0 text-right font-medium transition-colors", open && "bg-primary/10 text-primary")}>
      <Tooltip open={open} onOpenChange={setOpen} delayDuration={150}>
        <TooltipTrigger asChild>
          <button
            type="button"
            // A tooltip closes on press by default; a tap has no hover, so it must open instead.
            onClick={(event) => { event.preventDefault(); setOpen(true); }}
            className="flex h-12 w-full cursor-help items-center justify-end px-4 text-right uppercase tracking-[inherit] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {label}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} collisionPadding={12} className="max-w-[18rem] rounded-xl border-primary/50 px-3.5 py-3 normal-case tracking-normal">
          <span className="flex items-start gap-2.5 text-left">
            <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>
              <span className="block text-[13px] font-semibold text-primary">{label} Formula</span>
              <span className="mt-1 block text-xs font-normal leading-relaxed text-foreground">{formula}</span>
            </span>
          </span>
        </TooltipContent>
      </Tooltip>
    </TableHead>
  );
}
