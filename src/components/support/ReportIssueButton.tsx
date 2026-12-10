import { lazy, Suspense, useState } from "react";
import { LifeBuoy } from "lucide-react";
import { Button } from "@/components/ui/button";

const ReportIssueDialog = lazy(() => import("@/components/support/ReportIssueDialog"));

/** Header button for every signed-in user: report an issue or request a feature. */
export default function ReportIssueButton({ pagePath, pageTitle }: { pagePath: string; pageTitle?: string }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => { setLoaded(true); setOpen(true); }}
        className="h-9 gap-1.5 rounded-xl px-2.5 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
        title="Report an issue or request a feature"
        aria-label="Report an issue or request a feature"
      >
        <LifeBuoy className="h-4 w-4" />
        <span className="hidden text-[13px] font-medium xl:inline">Report issue</span>
      </Button>
      {loaded && (
        <Suspense fallback={null}>
          <ReportIssueDialog open={open} onOpenChange={setOpen} pagePath={pagePath} pageTitle={pageTitle} />
        </Suspense>
      )}
    </>
  );
}
