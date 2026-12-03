import type { MouseEventHandler } from "react";
import { MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";

interface QuoTagProps {
  href: string;
  size?: "sm" | "md";
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}

/**
 * Link to the lead's source chat, in Quo's own black and citric yellow (#EDFC47).
 * Fixed brand colours, so it reads the same (18.6:1) in light and dark. Never a yellow fill.
 */
export default function QuoTag({ href, size = "sm", onClick }: QuoTagProps) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title="Open source chat on Quo.com"
      onClick={onClick}
      className={cn(
        "inline-flex shrink-0 select-none items-center gap-1 rounded-[6px] border border-[#EDFC47]/45 bg-black font-black leading-normal tracking-[0.1em] text-[#EDFC47] transition-colors duration-200 hover:border-[#EDFC47] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        size === "sm" ? "px-[7px] py-0.5 text-[10px]" : "px-2 py-1 text-[11px]",
      )}
    >
      <MessageSquare className="h-[11px] w-[11px] shrink-0" strokeWidth={2.6} aria-hidden="true" />
      QUO
    </a>
  );
}
