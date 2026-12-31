import { describe, expect, it } from "vitest";
import {
  needsModelCheck,
  phoneVariants,
  ruleVerdict,
  saveTechVerdict,
  transcript,
  userPrompt,
  verifyModelVerdict,
  windowStart,
  type TechJob,
  type TechMessage,
} from "../../supabase/functions/_shared/lead-tech-status";

const job: TechJob = {
  id: "l1", service_type: "TV Mounting", service_details: "65in TV\non drywall", city: "Austin", state: "TX",
  zip_code: "78701", scheduled_date: "2026-11-28", customer_schedule_requirements: null, terms: "quoted",
  created_at: "2026-11-20T00:00:00Z",
};
const offer: TechMessage = { id: "1", sender: "agent", text: "Can you do TV mounting in Austin on Nov 28 for $120?", message_time: "2026-11-27T10:00:00Z" };
const yes: TechMessage = { id: "2", sender: "customer", text: "Yes I can do it, send the address", message_time: "2026-11-27T10:05:00Z" };

describe("lead tech status rules", () => {
  it("reads from 24h before contact but never before the lead existed", () => {
    expect(windowStart(job, { contacted_at: "2026-11-27T12:00:00Z" })).toBe("2026-11-26T12:00:00.000Z");
    expect(windowStart(job, { contacted_at: "2026-11-20T05:00:00Z" })).toBe("2026-11-20T00:00:00.000Z");
    expect(windowStart(job, { contacted_at: null })).toBeNull();
  });

  it("matches stored phone formats", () => {
    expect(phoneVariants("3055550123")).toEqual(["+13055550123", "13055550123", "3055550123"]);
    expect(phoneVariants("123")).toEqual([]);
  });

  it("decides no chat and no reply without the model", () => {
    expect(ruleVerdict([])?.verdict).toBe("no_chat");
    expect(ruleVerdict([offer])?.verdict).toBe("pending");
    expect(ruleVerdict([offer, yes])).toBeNull();
  });

  it("only re-asks the model when the tech wrote something new", () => {
    expect(needsModelCheck({ verdict: "agreed", verdict_checked_at: "2026-11-27T11:00:00Z" }, "2026-11-27T10:05:00Z")).toBe(false);
    expect(needsModelCheck({ verdict: "agreed", verdict_checked_at: "2026-11-27T11:00:00Z" }, "2026-11-27T12:00:00Z")).toBe(true);
    expect(needsModelCheck({ verdict: "pending", verdict_checked_at: null }, null)).toBe(true);
    expect(needsModelCheck({ verdict: "agreed", verdict_checked_at: "2026-11-27T11:00:00Z" }, null, true)).toBe(true);
  });

  it("keeps an agreed verdict only when the quote is the tech's own words", () => {
    expect(verifyModelVerdict({ verdict: "agreed", reason: "Said yes", quote: "yes I can do it" }, [offer, yes]))
      .toMatchObject({ verdict: "agreed", quote: "yes I can do it", quote_at: yes.message_time });
    // Quoting our own offer is not evidence.
    expect(verifyModelVerdict({ verdict: "agreed", reason: "x", quote: "Can you do TV mounting" }, [offer, yes]).verdict).toBe("unclear");
    expect(verifyModelVerdict({ verdict: "declined", reason: "x", quote: "made up" }, [offer, yes]).verdict).toBe("unclear");
    expect(verifyModelVerdict({ verdict: "sure" }, [offer, yes]).verdict).toBe("unclear");
    expect(verifyModelVerdict({ verdict: "pending", reason: "Asked about parking", quote: "" }, [offer, yes]))
      .toMatchObject({ verdict: "pending", quote: null });
  });

  it("fences the chat as data and labels speakers", () => {
    const prompt = userPrompt(job, [offer, yes]);
    expect(prompt).toContain("BEGIN CHAT");
    expect(prompt).toContain("Service: TV Mounting");
    expect(prompt).toContain("Details: 65in TV on drywall");
    expect(transcript([offer, yes])).toMatch(/OUR TEAM: Can you do.*\n.*TECH: Yes I can do it/);
  });
});

describe("processor notes in the tech status check", () => {
  it("treats bare contact words as no remark", async () => {
    const { hasProcessorRemark } = await import("../../supabase/functions/_shared/lead-tech-status");
    expect(hasProcessorRemark("texted")).toBe(false);
    expect(hasProcessorRemark("not-texted")).toBe(false);
    expect(hasProcessorRemark("called")).toBe(false);
    expect(hasProcessorRemark("ooa")).toBe(true);
    expect(hasProcessorRemark("caution - texted")).toBe(true);
    expect(hasProcessorRemark("today 1-3pm for $950 labor")).toBe(true);
  });

  it("asks the model when the processor wrote a remark, even without a chat or a reply", () => {
    expect(ruleVerdict([], "ooa")).toBeNull();
    expect(ruleVerdict([offer], "far away")).toBeNull();
    expect(ruleVerdict([], "texted")?.verdict).toBe("no_chat");
    expect(ruleVerdict([offer], "texted")?.verdict).toBe("pending");
  });

  it("accepts a quote from the processor note and records the source", () => {
    expect(verifyModelVerdict({ verdict: "declined", reason: "Out of area", quote: "ooa", quote_source: "processor_note" }, [offer], "ooa"))
      .toMatchObject({ verdict: "declined", quote: "ooa", quote_source: "processor_note", quote_at: null });
    // The source comes from where the quote is found, not from the model's claim.
    expect(verifyModelVerdict({ verdict: "agreed", reason: "Said yes", quote: "Yes I can do it", quote_source: "processor_note" }, [offer, yes], "texted"))
      .toMatchObject({ verdict: "agreed", quote_source: "tech_chat" });
    expect(verifyModelVerdict({ verdict: "agreed", reason: "x", quote: "for $950", quote_source: "processor_note" }, [offer], "texted"))
      .toMatchObject({ verdict: "unclear", quote_source: null });
  });

  it("fences the processor note next to the chat", () => {
    const prompt = userPrompt(job, [], "today 1-3pm for $950 labor");
    expect(prompt).toContain("BEGIN PROCESSOR NOTE");
    expect(prompt).toContain("today 1-3pm for $950 labor");
    expect(prompt).toContain("(no messages since contact)");
    expect(userPrompt(job, [offer])).toContain("--- BEGIN PROCESSOR NOTE (our team, about this technician) ---\n(none)");
  });
});

describe("saving a tech verdict", () => {
  /** Keeps one table in memory and answers like the API: an update that matches no row is not an error. */
  const table = (rows: Record<string, unknown>[]) => {
    const tests: ((row: Record<string, unknown>) => boolean)[] = [];
    let patch: Record<string, unknown> = {};
    const query = {
      update: (value: Record<string, unknown>) => { patch = value; return query; },
      eq: (column: string, value: unknown) => { tests.push((row) => row[column] !== null && row[column] === value); return query; },
      is: (column: string, value: null) => { tests.push((row) => row[column] === value); return query; },
      neq: (column: string, value: unknown) => { tests.push((row) => row[column] !== value); return query; },
      select: async () => {
        const hit = rows.filter((row) => tests.every((test) => test(row)));
        hit.forEach((row) => Object.assign(row, patch));
        return { data: hit.map((row) => ({ id: row.id })), error: null };
      },
    };
    return { from: () => query };
  };
  const verdict = verifyModelVerdict({ verdict: "declined", reason: "Out of area", quote: "ooa" }, [], "ooa");
  const NOW = "2026-12-31T10:00:00.000Z";

  it("saves the check of a tech without a phone number, so AI is not asked again", async () => {
    const row = { id: "t1", state: "texted", phone_key: null, verdict: "pending", verdict_checked_at: null };
    expect(await saveTechVerdict(table([row]) as never, { id: "t1", phone_key: null }, verdict, NOW)).toBe("saved");
    expect(row).toMatchObject({ verdict: "declined", verdict_checked_at: NOW });
    expect(needsModelCheck(row as never, null)).toBe(false);
  });

  it("does not save over a phone number that changed during the check", async () => {
    const row = { id: "t1", state: "texted", phone_key: "3055550199", verdict: "pending", verdict_checked_at: null };
    expect(await saveTechVerdict(table([row]) as never, { id: "t1", phone_key: "3055550123" }, verdict, NOW)).toBe("changed");
    expect(row.verdict).toBe("pending");
  });
});
