import { describe, expect, it } from "vitest";
import { buildTechEntry } from "./lead-techs";
import { PERSON_NOTE_COLORS, TECH_CHIP_COLORS, assignPersonNoteColors, techNoteDisplay } from "./tech-note-colors";
import { gradientHues, minTextContrast } from "@/test/tailwind-contrast";

describe("assignPersonNoteColors", () => {
  const by = (user_id: string | null, user_name: string | null = null) => ({ user_id, user_name });
  const people = (count: number) => Array.from({ length: count }, (_, i) => by(`user-${i}`));

  it("gives every person in a full thread a different colour", () => {
    const colors = assignPersonNoteColors(people(PERSON_NOTE_COLORS.length), "me");
    expect(new Set(colors.values()).size).toBe(PERSON_NOTE_COLORS.length);
  });

  it("separates two people whose hashed colour is the same", () => {
    // One palette length apart, so both start from the same colour.
    const twin = String.fromCharCode("a".charCodeAt(0) + PERSON_NOTE_COLORS.length);
    const alone = assignPersonNoteColors([by(twin)], "me").get(twin);
    const both = assignPersonNoteColors([by("a"), by(twin)], "me");
    expect(both.get("a")).toBe(alone);
    expect(both.get(twin)).not.toBe(both.get("a"));
  });

  it("keeps existing colours when someone new writes, and leaves me out", () => {
    const before = assignPersonNoteColors([by("a"), by("me"), by("b")], "me");
    const after = assignPersonNoteColors([by("a"), by("me"), by("b"), by("k"), by("a")], "me");
    expect(after.get("a")).toBe(before.get("a"));
    expect(after.get("b")).toBe(before.get("b"));
    expect(after.has("me")).toBe(false);
  });

  it("still colours everyone when there are more people than colours", () => {
    const colors = assignPersonNoteColors(people(PERSON_NOTE_COLORS.length + 5), "me");
    expect(colors.size).toBe(PERSON_NOTE_COLORS.length + 5);
    expect([...colors.values()].every(Boolean)).toBe(true);
  });

  it("uses the name for legacy rows and one fallback for unknown authors", () => {
    const colors = assignPersonNoteColors([by(null, " Sara "), by(null, "Sara"), by(null), by(null, "")], "me");
    expect([...colors.keys()]).toEqual(["Sara", "unknown"]);
  });
});

describe("techNoteDisplay", () => {
  it("colours a tech entry by its number and splits off the heading", () => {
    const tech1 = techNoteDisplay(buildTechEntry(1, { name: "Michael", phone: "(785) 816-5182", note: "texted" }));
    const tech2 = techNoteDisplay("Tech 2: Ronny - (816) 536-4348 - Monday 12-2pm");
    expect(tech1).toEqual({ techNumber: 1, body: "Michael - (785) 816-5182 - texted", chip: TECH_CHIP_COLORS[0] });
    expect(tech2?.techNumber).toBe(2);
    expect(tech2?.body).toBe("Ronny - (816) 536-4348 - Monday 12-2pm");
    // The defect: Tech 1 and Tech 2 looked identical.
    expect(tech1?.chip).not.toBe(tech2?.chip);
  });

  it("gives the same tech the same colour and cycles after the palette runs out", () => {
    expect(techNoteDisplay("Tech 3: A")?.chip).toBe(techNoteDisplay("tech #3 - B")?.chip);
    expect(techNoteDisplay(`Tech ${TECH_CHIP_COLORS.length + 1}: C`)?.chip).toBe(TECH_CHIP_COLORS[0]);
  });

  it("leaves ordinary notes and mid-sentence mentions uncoloured", () => {
    expect(techNoteDisplay("Ronny confirmed, customer informed.")).toBeNull();
    expect(techNoteDisplay("Called Tech 2: no answer")).toBeNull();
    expect(techNoteDisplay("Tech 0: invalid")).toBeNull();
    expect(techNoteDisplay("")).toBeNull();
    expect(techNoteDisplay(null)).toBeNull();
  });
});

describe("person note colours", () => {
  it("are soft one-hue gradients with readable text (WCAG AA) in light and dark mode", () => {
    for (const { bubble } of PERSON_NOTE_COLORS) {
      expect(bubble).toMatch(/(^| )bg-gradient-to-br /);
      for (const mode of ["light", "dark"] as const) {
        expect(minTextContrast(bubble, mode), `${bubble} (${mode})`).toBeGreaterThanOrEqual(4.5);
        const [from, to] = gradientHues(bubble, mode);
        expect(to, `${bubble} (${mode})`).toBe(from);
      }
    }
  });
});
