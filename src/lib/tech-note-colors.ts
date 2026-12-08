/**
 * Colours for the CS and Processor notes threads.
 *
 * The bubble and avatar follow the PERSON: my notes keep the blue bubble, and everyone else
 * has one colour for all their notes in a thread. A processor note that starts with a
 * "Tech N:" heading (as written by the tech form, see lead-techs.ts) also gets a "TECH N"
 * chip in tech N's colour. Display only: the saved note text is never changed.
 */

export interface PersonNoteColor {
  /** Classes for the bubble background, border and text. */
  bubble: string;
  /** Classes for the avatar circle. */
  avatar: string;
}

// Soft same-hue gradients (AA on both stops). Literal class strings so Tailwind keeps them. No blues: nobody may look like "my" bubble.
// No teal or pink either: too close to emerald and rose / fuchsia, above all in dark mode.
export const PERSON_NOTE_COLORS: readonly PersonNoteColor[] = [
  {
    bubble: "border-emerald-300 bg-gradient-to-br from-emerald-50 to-emerald-100 text-emerald-950 dark:border-emerald-500/50 dark:from-emerald-500/25 dark:to-emerald-500/10 dark:text-emerald-50",
    avatar: "bg-emerald-200 text-emerald-900 dark:bg-emerald-500/30 dark:text-emerald-100",
  },
  {
    bubble: "border-amber-300 bg-gradient-to-br from-amber-50 to-amber-100 text-amber-950 dark:border-amber-500/50 dark:from-amber-500/25 dark:to-amber-500/10 dark:text-amber-50",
    avatar: "bg-amber-200 text-amber-900 dark:bg-amber-500/30 dark:text-amber-100",
  },
  {
    bubble: "border-violet-300 bg-gradient-to-br from-violet-50 to-violet-100 text-violet-950 dark:border-violet-500/50 dark:from-violet-500/25 dark:to-violet-500/10 dark:text-violet-50",
    avatar: "bg-violet-200 text-violet-900 dark:bg-violet-500/30 dark:text-violet-100",
  },
  {
    bubble: "border-rose-300 bg-gradient-to-br from-rose-50 to-rose-100 text-rose-950 dark:border-rose-500/50 dark:from-rose-500/25 dark:to-rose-500/10 dark:text-rose-50",
    avatar: "bg-rose-200 text-rose-900 dark:bg-rose-500/30 dark:text-rose-100",
  },
  {
    bubble: "border-orange-300 bg-gradient-to-br from-orange-50 to-orange-100 text-orange-950 dark:border-orange-500/50 dark:from-orange-500/25 dark:to-orange-500/10 dark:text-orange-50",
    avatar: "bg-orange-200 text-orange-900 dark:bg-orange-500/30 dark:text-orange-100",
  },
  {
    bubble: "border-lime-300 bg-gradient-to-br from-lime-50 to-lime-100 text-lime-950 dark:border-lime-500/50 dark:from-lime-500/25 dark:to-lime-500/10 dark:text-lime-50",
    avatar: "bg-lime-200 text-lime-900 dark:bg-lime-500/30 dark:text-lime-100",
  },
  {
    bubble: "border-fuchsia-300 bg-gradient-to-br from-fuchsia-50 to-fuchsia-100 text-fuchsia-950 dark:border-fuchsia-500/50 dark:from-fuchsia-500/25 dark:to-fuchsia-500/10 dark:text-fuchsia-50",
    avatar: "bg-fuchsia-200 text-fuchsia-900 dark:bg-fuchsia-500/30 dark:text-fuchsia-100",
  },
  {
    bubble: "border-stone-300 bg-gradient-to-br from-stone-50 to-stone-100 text-stone-950 dark:border-stone-500/50 dark:from-stone-500/25 dark:to-stone-500/10 dark:text-stone-50",
    avatar: "bg-stone-200 text-stone-900 dark:bg-stone-500/30 dark:text-stone-100",
  },
];

// "TECH N" chip. It has its own background so it reads on any bubble. Cycles after six techs.
export const TECH_CHIP_COLORS: readonly string[] = [
  "border-sky-400 bg-sky-50 text-sky-800 dark:border-sky-400/60 dark:bg-sky-950 dark:text-sky-200",
  "border-emerald-400 bg-emerald-50 text-emerald-800 dark:border-emerald-400/60 dark:bg-emerald-950 dark:text-emerald-200",
  "border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-400/60 dark:bg-amber-950 dark:text-amber-200",
  "border-violet-400 bg-violet-50 text-violet-800 dark:border-violet-400/60 dark:bg-violet-950 dark:text-violet-200",
  "border-rose-400 bg-rose-50 text-rose-800 dark:border-rose-400/60 dark:bg-rose-950 dark:text-rose-200",
  "border-teal-400 bg-teal-50 text-teal-800 dark:border-teal-400/60 dark:bg-teal-950 dark:text-teal-200",
];

// Same heading shape lead-techs.ts counts, anchored to the start of the note.
const LEADING_TECH_HEADING = /^\s*tech[ \t]*#?[ \t]*(\d+)[ \t]*(?::|-|–)?[ \t]*/i;

export interface TechNoteDisplay {
  techNumber: number;
  /** The note text after the "Tech N:" heading (the chip shows the heading). */
  body: string;
  /** Classes for the "TECH N" chip. */
  chip: string;
}

interface NoteAuthor {
  user_id: string | null;
  user_name?: string | null;
}

/** Identifies a note's author: the user id, or the name on legacy rows without one. */
export function noteAuthorKey(note: NoteAuthor): string {
  return note.user_id?.trim() || note.user_name?.trim() || "unknown";
}

/**
 * One colour per person in a thread, keyed by noteAuthorKey. Each person starts from a colour
 * hashed from their key, so they usually keep it on every lead; if someone earlier in the
 * thread already has it, they take the next free one. Expects notes oldest first, so a new
 * author never changes the colours already shown. Colours repeat only when all are in use.
 */
export function assignPersonNoteColors(
  notes: readonly NoteAuthor[],
  myUserId: string | null | undefined,
): Map<string, PersonNoteColor> {
  const assigned = new Map<string, PersonNoteColor>();
  const used = new Set<number>();
  const size = PERSON_NOTE_COLORS.length;
  for (const note of notes) {
    const key = noteAuthorKey(note);
    if (assigned.has(key) || (myUserId && note.user_id === myUserId)) continue;
    let hash = 0;
    for (const character of key) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
    let index = hash % size;
    if (used.size < size) while (used.has(index)) index = (index + 1) % size;
    used.add(index);
    assigned.set(key, PERSON_NOTE_COLORS[index]);
  }
  return assigned;
}

/** The tech chip and text for a processor note, or null when it is not a tech entry. */
export function techNoteDisplay(content: string | null | undefined): TechNoteDisplay | null {
  if (!content) return null;
  const match = LEADING_TECH_HEADING.exec(content);
  if (!match) return null;
  const techNumber = Number.parseInt(match[1], 10);
  if (!Number.isFinite(techNumber) || techNumber < 1) return null;
  return {
    techNumber,
    body: content.slice(match[0].length),
    chip: TECH_CHIP_COLORS[(techNumber - 1) % TECH_CHIP_COLORS.length],
  };
}
