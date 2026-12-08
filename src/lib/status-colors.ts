import type { LeadStatus } from "@/types";

/**
 * The one source of lead status colours: card top line, status badge and dot, sidebar,
 * filters, the Areas breakdown and the Schedule timeline. Literal class strings so Tailwind keeps them.
 * Gradients stay within one hue: the colour means a status, so it must never drift towards another.
 */
export interface StatusTone {
  dot: string;
  /** Gradient stops for the 3px line along the top of a lead card. */
  line: string;
  /** Soft same-hue gradient pill. Text passes WCAG AA (4.5:1) on both stops, light and dark. */
  badge: string;
  /**
   * Filled same-hue gradient block (background, border, text) for solid surfaces such as
   * Schedule timeline jobs. Stops are chosen so the small text passes AA on both of them.
   */
  block: string;
}

const TONES = {
  red: {
    dot: "bg-red-500",
    line: "from-red-500 via-red-500/70",
    badge: "border-red-300 bg-gradient-to-br from-red-100 to-red-200 text-red-800 dark:border-red-500/40 dark:from-red-500/25 dark:to-red-500/10 dark:text-red-200",
    block: "bg-gradient-to-r from-red-700 to-red-800 border-red-900/30 text-white",
  },
  orange: {
    dot: "bg-orange-500",
    line: "from-orange-500 via-orange-500/70",
    badge: "border-orange-300 bg-gradient-to-br from-orange-100 to-orange-200 text-orange-800 dark:border-orange-500/40 dark:from-orange-500/25 dark:to-orange-500/10 dark:text-orange-200",
    block: "bg-gradient-to-r from-orange-700 to-orange-800 border-orange-900/30 text-white",
  },
  amber: {
    dot: "bg-amber-500",
    line: "from-amber-500 via-amber-500/70",
    badge: "border-amber-300 bg-gradient-to-br from-amber-100 to-amber-200 text-amber-800 dark:border-amber-500/40 dark:from-amber-500/25 dark:to-amber-500/10 dark:text-amber-200",
    block: "bg-gradient-to-r from-amber-300 to-amber-500 border-amber-700/20 text-amber-950",
  },
  yellow: {
    dot: "bg-yellow-500",
    line: "from-yellow-500 via-yellow-500/70",
    badge: "border-yellow-300 bg-gradient-to-br from-yellow-100 to-yellow-200 text-yellow-800 dark:border-yellow-500/40 dark:from-yellow-500/25 dark:to-yellow-500/10 dark:text-yellow-200",
    block: "bg-gradient-to-r from-yellow-300 to-yellow-500 border-yellow-700/20 text-yellow-950",
  },
  lime: {
    dot: "bg-lime-500",
    line: "from-lime-500 via-lime-500/70",
    badge: "border-lime-300 bg-gradient-to-br from-lime-100 to-lime-200 text-lime-800 dark:border-lime-500/40 dark:from-lime-500/25 dark:to-lime-500/10 dark:text-lime-200",
    block: "bg-gradient-to-r from-lime-300 to-lime-500 border-lime-700/20 text-lime-950",
  },
  green: {
    dot: "bg-green-500",
    line: "from-green-500 via-green-500/70",
    badge: "border-green-300 bg-gradient-to-br from-green-100 to-green-200 text-green-800 dark:border-green-500/40 dark:from-green-500/25 dark:to-green-500/10 dark:text-green-200",
    block: "bg-gradient-to-r from-green-700 to-green-800 border-green-900/30 text-white",
  },
  emerald: {
    dot: "bg-emerald-500",
    line: "from-emerald-500 via-emerald-500/70",
    badge: "border-emerald-300 bg-gradient-to-br from-emerald-100 to-emerald-200 text-emerald-800 dark:border-emerald-500/40 dark:from-emerald-500/25 dark:to-emerald-500/10 dark:text-emerald-200",
    block: "bg-gradient-to-r from-emerald-700 to-emerald-800 border-emerald-900/30 text-white",
  },
  teal: {
    dot: "bg-teal-500",
    line: "from-teal-500 via-teal-500/70",
    badge: "border-teal-300 bg-gradient-to-br from-teal-100 to-teal-200 text-teal-800 dark:border-teal-500/40 dark:from-teal-500/25 dark:to-teal-500/10 dark:text-teal-200",
    block: "bg-gradient-to-r from-teal-700 to-teal-800 border-teal-900/30 text-white",
  },
  cyan: {
    dot: "bg-cyan-500",
    line: "from-cyan-500 via-cyan-500/70",
    badge: "border-cyan-300 bg-gradient-to-br from-cyan-100 to-cyan-200 text-cyan-800 dark:border-cyan-500/40 dark:from-cyan-500/25 dark:to-cyan-500/10 dark:text-cyan-200",
    block: "bg-gradient-to-r from-cyan-700 to-cyan-800 border-cyan-900/30 text-white",
  },
  sky: {
    dot: "bg-sky-500",
    line: "from-sky-500 via-sky-500/70",
    badge: "border-sky-300 bg-gradient-to-br from-sky-100 to-sky-200 text-sky-800 dark:border-sky-500/40 dark:from-sky-500/25 dark:to-sky-500/10 dark:text-sky-200",
    block: "bg-gradient-to-r from-sky-700 to-sky-800 border-sky-900/30 text-white",
  },
  blue: {
    dot: "bg-blue-500",
    line: "from-blue-500 via-blue-500/70",
    badge: "border-blue-300 bg-gradient-to-br from-blue-100 to-blue-200 text-blue-800 dark:border-blue-500/40 dark:from-blue-500/25 dark:to-blue-500/10 dark:text-blue-200",
    block: "bg-gradient-to-r from-blue-700 to-blue-800 border-blue-900/30 text-white",
  },
  indigo: {
    dot: "bg-indigo-500",
    line: "from-indigo-500 via-indigo-500/70",
    badge: "border-indigo-300 bg-gradient-to-br from-indigo-100 to-indigo-200 text-indigo-800 dark:border-indigo-500/40 dark:from-indigo-500/25 dark:to-indigo-500/10 dark:text-indigo-200",
    block: "bg-gradient-to-r from-indigo-700 to-indigo-800 border-indigo-900/30 text-white",
  },
  violet: {
    dot: "bg-violet-500",
    line: "from-violet-500 via-violet-500/70",
    badge: "border-violet-300 bg-gradient-to-br from-violet-100 to-violet-200 text-violet-800 dark:border-violet-500/40 dark:from-violet-500/25 dark:to-violet-500/10 dark:text-violet-200",
    block: "bg-gradient-to-r from-violet-700 to-violet-800 border-violet-900/30 text-white",
  },
  purple: {
    dot: "bg-purple-500",
    line: "from-purple-500 via-purple-500/70",
    badge: "border-purple-300 bg-gradient-to-br from-purple-100 to-purple-200 text-purple-800 dark:border-purple-500/40 dark:from-purple-500/25 dark:to-purple-500/10 dark:text-purple-200",
    block: "bg-gradient-to-r from-purple-700 to-purple-800 border-purple-900/30 text-white",
  },
  fuchsia: {
    dot: "bg-fuchsia-500",
    line: "from-fuchsia-500 via-fuchsia-500/70",
    badge: "border-fuchsia-300 bg-gradient-to-br from-fuchsia-100 to-fuchsia-200 text-fuchsia-800 dark:border-fuchsia-500/40 dark:from-fuchsia-500/25 dark:to-fuchsia-500/10 dark:text-fuchsia-200",
    block: "bg-gradient-to-r from-fuchsia-700 to-fuchsia-800 border-fuchsia-900/30 text-white",
  },
  pink: {
    dot: "bg-pink-500",
    line: "from-pink-500 via-pink-500/70",
    badge: "border-pink-300 bg-gradient-to-br from-pink-100 to-pink-200 text-pink-800 dark:border-pink-500/40 dark:from-pink-500/25 dark:to-pink-500/10 dark:text-pink-200",
    block: "bg-gradient-to-r from-pink-700 to-pink-800 border-pink-900/30 text-white",
  },
  gray: {
    dot: "bg-gray-500",
    line: "from-gray-500 via-gray-500/70",
    badge: "border-gray-300 bg-gradient-to-br from-gray-100 to-gray-200 text-gray-800 dark:border-gray-500/40 dark:from-gray-500/25 dark:to-gray-500/10 dark:text-gray-200",
    block: "bg-gradient-to-r from-gray-700 to-gray-800 border-gray-900/30 text-white",
  },
  // Tailwind has no brown. Used for Needs Reschedule so it cannot be mistaken for Urgent red.
  brown: {
    dot: "bg-[#a0694a]",
    line: "from-[#a0694a] via-[#a0694a]/70",
    badge: "border-[#c9a88a] bg-gradient-to-br from-[#f0e2d5] to-[#e6cfb9] text-[#5c3a21] dark:border-[#a0694a]/50 dark:from-[#a0694a]/25 dark:to-[#a0694a]/10 dark:text-[#ecd5c0]",
    block: "bg-gradient-to-r from-[#a0694a] to-[#7a4f37] border-[#5c3a21]/30 text-white",
  },
  // Deeper than Urgent red at every stop so Scammed never reads as Urgent.
  darkRed: {
    dot: "bg-red-800 dark:bg-red-700",
    line: "from-red-800 via-red-800/70 dark:from-red-700 dark:via-red-700/70",
    badge: "border-red-400 bg-gradient-to-br from-red-200 to-red-300 text-red-950 dark:border-red-800 dark:from-red-950 dark:to-red-900 dark:text-red-200",
    block: "bg-gradient-to-r from-red-900 to-red-950 border-red-950/40 text-white",
  },
} satisfies Record<string, StatusTone>;

// 25 statuses: a few related ones share a colour, so a status is never shown by colour alone.
const STATUS_TONE: Record<LeadStatus, keyof typeof TONES> = {
  urgent_job: "red",
  scammed: "darkRed",
  waiting_complete_details: "amber",
  pending_to_send: "amber",
  cancellation_requested: "amber",
  quote_sent_need_follow_up: "orange",
  waiting_customer_response: "yellow",
  needs_quote: "purple",
  tech_making_quote: "violet",
  quote_change: "pink",
  quote_sent_waiting: "blue",
  quote_updated: "blue",
  post_visit_quote_sent_waiting: "fuchsia",
  post_visit_confirmation: "teal",
  need_tech: "indigo",
  scheduled: "cyan",
  job_in_progress: "sky",
  needs_reschedule: "brown",
  payment_pending: "lime",
  activate_customer: "emerald",
  job_done: "emerald",
  partial_paid: "emerald",
  payment_requested: "emerald",
  paid: "green",
  cancelled: "gray",
};

/** Colours for a status; grey for a value this build does not know. */
export function statusTone(status: string | null | undefined): StatusTone {
  return TONES[STATUS_TONE[status as LeadStatus]] ?? TONES.gray;
}

const mapTones = (key: keyof StatusTone) =>
  Object.fromEntries(
    Object.entries(STATUS_TONE).map(([status, name]) => [status, TONES[name][key]]),
  ) as Record<LeadStatus, string>;

export const STATUS_DOT_COLORS = mapTones("dot");
export const STATUS_COLORS = mapTones("badge");
