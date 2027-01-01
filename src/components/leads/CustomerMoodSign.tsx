import { cn } from "@/lib/utils";
import type { Mood } from "@/lib/customer-mood";

/**
 * Hand-drawn mood signs. Movement is in src/index.css (.mood-sign): Angry and In a hurry always
 * move, the others on hover or focus, and none when the device asks for reduced motion.
 * The label beside the sign carries the meaning; the drawing is decoration.
 */
const DRAWINGS: Record<Mood, JSX.Element> = {
  calm: (
    <>
      <path className="mood-wave" d="M1 9.5c1.75-2 3.5-2 5.25 0s3.5 2 5.25 0 3.5-2 5.25 0 3.5 2 5.25 0" />
      <path className="mood-wave mood-wave-late" d="M1 15.5c1.75-2 3.5-2 5.25 0s3.5 2 5.25 0 3.5-2 5.25 0 3.5 2 5.25 0" opacity="0.55" />
    </>
  ),
  angry: (
    <>
      <path className="mood-flame" d="M12 2.5c.6 3.4 5.9 5.6 5.9 11.2A5.9 5.9 0 0 1 12 21.5a5.9 5.9 0 0 1-5.9-6.2c0-2.3 1.2-3.9 2.3-5 .2 1.5.8 2.3 1.7 2.7C9.9 9.2 10.3 5.3 12 2.5Z" fill="currentColor" fillOpacity="0.25" />
      <path className="mood-flame-core" d="M12 13.6c1.5 1.3 2.3 2.3 2.3 3.8a2.3 2.3 0 0 1-4.6 0c0-1.5.8-2.5 2.3-3.8Z" fill="currentColor" stroke="none" />
    </>
  ),
  hurry: (
    <>
      <path d="M9.5 2.5h5M12 2.5v3M18.3 6.7l1.3-1.3" />
      <circle cx="12" cy="13.5" r="8" />
      <path className="mood-hand" d="M12 13.5V8.5" />
    </>
  ),
  casual: (
    <g className="mood-bubble">
      <path d="M20.5 11.2c0 4-3.8 7.2-8.5 7.2-1 0-2-.15-2.9-.4L4.5 20l1.2-3.7c-1.4-1.3-2.2-3.1-2.2-5.1C3.5 7.2 7.3 4 12 4s8.5 3.2 8.5 7.2Z" />
      <path d="M8.3 11.2h.01M12 11.2h.01M15.7 11.2h.01" strokeWidth="2.6" />
    </g>
  ),
  confused: (
    <g className="mood-question">
      <path d="M7.8 8.3C8 5.7 9.8 4 12.2 4c2.5 0 4.4 1.7 4.4 4 0 3.3-4.4 3.5-4.4 6.9" />
      <path d="M12.2 19.5h.01" strokeWidth="3" />
    </g>
  ),
};

export function CustomerMoodSign({ mood, still = false, className }: { mood: Mood; still?: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false" data-mood={mood}
      className={cn("h-4 w-4 shrink-0 overflow-visible", !still && "mood-sign", className)}
    >
      {DRAWINGS[mood]}
    </svg>
  );
}
