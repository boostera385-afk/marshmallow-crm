import { useEffect } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

interface ScreenshotViewerProps {
  /** Image URLs (signed URLs or data URLs). */
  images: string[];
  /** Index of the open image, or null when closed. */
  index: number | null;
  onIndexChange: (index: number | null) => void;
  title: string;
}

/** Shows a screenshot inside the CRM: close with ✕, Esc or a click outside; ← → between images. */
export default function ScreenshotViewer({ images, index, onIndexChange, title }: ScreenshotViewerProps) {
  const open = index !== null && index >= 0 && index < images.length;
  const count = images.length;
  const go = (step: number) => {
    if (index === null || count < 2) return;
    onIndexChange((index + step + count) % count);
  };

  useEffect(() => {
    if (!open || count < 2) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight") go(1);
      if (event.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onIndexChange(null); }}>
      <DialogContent className="max-w-[min(96vw,1200px)] gap-3 p-4 sm:p-5">
        <div className="pr-8">
          <DialogTitle className="text-base">{title}</DialogTitle>
          <DialogDescription>
            {count > 1 ? `Screenshot ${(index ?? 0) + 1} of ${count} · use ← → to switch` : "Screenshot"}
          </DialogDescription>
        </div>
        {open && (
          <div className="relative flex items-center justify-center rounded-xl bg-muted/40">
            <img
              src={images[index]}
              alt={`${title}: screenshot ${index + 1}`}
              className="max-h-[78vh] w-auto max-w-full rounded-lg object-contain"
            />
            {count > 1 && (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  onClick={() => go(-1)}
                  className="absolute left-2 top-1/2 h-9 w-9 -translate-y-1/2 rounded-full shadow-md"
                  aria-label="Previous screenshot"
                >
                  <ChevronLeft className="h-5 w-5" />
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  onClick={() => go(1)}
                  className="absolute right-2 top-1/2 h-9 w-9 -translate-y-1/2 rounded-full shadow-md"
                  aria-label="Next screenshot"
                >
                  <ChevronRight className="h-5 w-5" />
                </Button>
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
