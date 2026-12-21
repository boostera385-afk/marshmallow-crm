// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  assessJobStart, buildJobStartTranscript, customerConfirms, isAcknowledgementOnly, isCompletedWording, isContactWording, isStartedWording, mentions, parseJobStartBatch, resolveQuote, techCompleted, techConfirms,
  type JobStartCheck, type JobStartMessage,
} from "../../supabase/functions/_shared/job-start";
import { createJobStartHandler, type JobStartDb } from "../../supabase/functions/_shared/job-start-handler";

const text = (sender: "customer" | "agent", body: string, at: string): JobStartMessage => ({
  id: `${sender}-${at}`, kind: "text", sender, direction: sender === "customer" ? "inbound" : "outgoing", text: body, message_time: at, quo_message_id: `m-${at}`, dialogue: [],
});
const job = (overrides: Partial<JobStartCheck> = {}): JobStartCheck => ({
  lead_id: "16500000-0000-4000-8000-0000000000a1", lease: "16500000-0000-4000-8000-0000000000f1", generation: 1, attempts: 1, job_id: "SYN-A",
  customer_name: "Alice Sample", address: "1 Main St", service_type: "AC Repair", tech_name: "Sam", scheduled_date: "2026-12-03",
  scheduled_time_start: "10:00:00", scheduled_time_end: "12:00:00", window_start: "2026-12-01T00:00:00Z", other_jobs: [{ job_id: "SYN-C", customer_name: "Carol" }],
  tech_messages: [text("agent", "Did you talk to Alice?", "2026-12-03T13:00:00Z"), text("customer", "Talked to Alice, heading there now", "2026-12-03T14:00:00Z")],
  customer_messages: [text("agent", "Did the technician call you?", "2026-12-03T13:00:00Z"), text("customer", "Yes he called me this morning", "2026-12-03T14:05:00Z")],
  ...overrides,
});
const aiReply = (content: object) => vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: 200 }));
const answer = (overrides: object = {}) => ({ analysis: "x", tech_confirms: true, tech_items: [1], customer_confirms: true, customer_items: [3], tech_completed: false, tech_completed_items: [],
  work_started: false, started_items: [], blocked: false, block_items: [], reason: "Both confirmed.", ...overrides });

describe("transcript", () => {
  it("labels each person in their own chat and keeps our team separate", () => {
    const items = buildJobStartTranscript(job());
    expect(items.map((item) => [item.id, item.chat, item.from])).toEqual([
      [0, "technician_chat", "our_team"], [1, "technician_chat", "technician"], [2, "customer_chat", "our_team"], [3, "customer_chat", "customer"]]);
  });
  it("drops messages before the window and treats only the other party's call lines as theirs", () => {
    const call: JobStartMessage = { id: "c1", kind: "call_transcript", sender: null, direction: null, text: "flat", message_time: "2026-12-03T15:00:00Z", quo_message_id: "c1:call.transcript.completed",
      dialogue: [{ speaker: "our_team", content: "Did he reach you?" }, { speaker: "customer", content: "Yes he texted me" }] };
    const items = buildJobStartTranscript(job({ tech_messages: [text("customer", "old job talk", "2026-11-20T10:00:00Z")], customer_messages: [call] }));
    expect(items.map((item) => [item.from, item.via, item.text])).toEqual([["our_team", "call", "Did he reach you?"], ["customer", "call", "Yes he texted me"]]);
  });
});

describe("quotes", () => {
  const items = buildJobStartTranscript(job());
  it("takes only the cited person's words from their own chat", () => {
    expect(resolveQuote(items, [1], "technician")).toBe("Talked to Alice, heading there now");
    expect(resolveQuote(items, [0, 2], "technician")).toBeNull(); // our team, not the technician
    expect(resolveQuote(items, [1], "customer")).toBeNull(); // technician words never count for the customer
    expect(resolveQuote(items, ["1", 99], "technician")).toBeNull();
  });
  it.each(["I will call her", "Haven't talked to him yet", "couldn't reach her", "Did he call?", "Not coming today"])("rejects non-contact wording: %s", (words) => {
    expect(isContactWording(words)).toBe(false);
  });
  it.each(["Yes", "Talked to Alice, heading there now", "He came and is working", "On my way"])("accepts contact wording: %s", (words) => {
    expect(isContactWording(words)).toBe(true);
  });
});

describe("assessJobStart", () => {
  it("makes no AI call when neither person wrote anything", async () => {
    const fetcher = vi.fn();
    const result = await assessJobStart(job({ tech_messages: [text("agent", "Any update?", "2026-12-03T13:00:00Z")], customer_messages: [] }), "key", fetcher);
    expect(fetcher).not.toHaveBeenCalled();
    expect(result).toMatchObject({ decision: "checked" });
    expect(result.tech_quote).toBeUndefined();
  });
  it("returns both verbatim quotes when both confirm", async () => {
    const fetcher = aiReply(answer());
    const result = await assessJobStart(job(), "key", fetcher);
    expect(result).toMatchObject({ decision: "checked", reason: "Checked against the saved conversation.", ai_note: "Both confirmed.", tech_quote: "Talked to Alice, heading there now", customer_quote: "Yes he called me this morning", completed_quote: null,
      started_quote: null, started_side: null, blocked: false, block_quote: null, block_side: null,
      claims: { tech_confirms: true, customer_confirms: true, tech_completed: false, work_started: false, blocked: false }, rejected: [], rules_version: 4, model: "gpt-4o-mini",
      evidence: { tech_confirms: { message_id: "customer-2026-12-03T14:00:00Z", via: "text", side: "technician" } } });
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(JSON.parse(body.messages[1].content).otherJobs).toEqual([{ job_id: "SYN-C", customer_name: "Carol" }]);
  });
  it("drops a side whose cited item is our team's words", async () => {
    const result = await assessJobStart(job(), "key", aiReply(answer({ customer_items: [2] })));
    expect(result.tech_quote).toBe("Talked to Alice, heading there now");
    expect(result.customer_quote).toBeNull();
    // The shown reason agrees with what was counted; the AI's own sentence is kept apart.
    expect(result.reason).toBe("Not counted: the customer's words did not clearly show contact about this job.");
    expect(result.ai_note).toBe("Both confirmed.");
    expect(result.rejected).toEqual([{ claim: "customer_confirms", why: "not_their_words" }]);
  });
  it("reports a problem with the person's own words", async () => {
    const result = await assessJobStart(job({ customer_messages: [text("customer", "He never showed up", "2026-12-03T16:00:00Z")] }), "key",
      aiReply(answer({ customer_confirms: false, customer_items: [], blocked: true, block_items: [2] })));
    expect(result).toMatchObject({ blocked: true, block_quote: "He never showed up", block_side: "customer" });
  });
  it("is unavailable without a key, on provider errors and on invalid answers; never a confirmation", async () => {
    expect(await assessJobStart(job(), undefined)).toMatchObject({ decision: "unavailable" });
    expect(await assessJobStart(job(), "key", vi.fn().mockResolvedValue(new Response("{}", { status: 429 })))).toMatchObject({ decision: "unavailable", provider_status: 429 });
    expect(await assessJobStart(job(), "key", aiReply({ tech_confirms: "yes" }))).toMatchObject({ decision: "unavailable" });
    expect(await assessJobStart(job(), "key", vi.fn().mockRejectedValue(new Error("network")))).toMatchObject({ decision: "unavailable" });
  });
});

// Manager's rule (2026-12-09): the technician saying the job is completed moves it to Payment Pending.
describe("technician says the job is completed", () => {
  const done = (words: string) => job({ tech_messages: [text("agent", "Any update on Alice?", "2026-12-03T13:00:00Z"), text("customer", words, "2026-12-03T18:00:00Z")] });
  it.each(["Job done at Alice", "Alice finished, all good", "Completed the job for Alice", "All set at Alice"])("returns the technician's completion words: %s", async (words) => {
    const result = await assessJobStart(done(words), "key", aiReply(answer({ tech_confirms: false, tech_items: [], customer_confirms: false, customer_items: [], tech_completed: true, tech_completed_items: [1] })));
    expect(result).toMatchObject({ decision: "checked", completed_quote: words });
  });
  it.each(["Almost done at Alice", "Done for today at Alice, coming back tomorrow", "Alice will be done tomorrow", "Alice not done yet", "Is Alice done?", "Alice waiting for parts, done when they come"])("never counts unfinished work: %s", async (words) => {
    const result = await assessJobStart(done(words), "key", aiReply(answer({ tech_confirms: false, tech_items: [], customer_confirms: false, customer_items: [], tech_completed: true, tech_completed_items: [1] })));
    expect(result.completed_quote).toBeNull();
    expect(result.reason).toContain("Not counted: the technician's words did not clearly say this job is completed.");
  });
  it("never counts our team's question, the customer's words or another job's completion", async () => {
    const tech = [text("customer", "Carol job done", "2026-12-03T17:00:00Z"), text("agent", "Is Alice done", "2026-12-03T18:00:00Z")];
    const customer = [text("customer", "He is done", "2026-12-03T18:10:00Z")];
    const items = buildJobStartTranscript(job({ tech_messages: tech, customer_messages: customer }));
    expect(items.filter((item) => techCompleted(item, items))).toEqual([]);
    const result = await assessJobStart(job({ tech_messages: tech, customer_messages: customer }), "key",
      aiReply(answer({ tech_confirms: false, tech_items: [], customer_confirms: false, customer_items: [], tech_completed: true, tech_completed_items: [0, 1, 2] })));
    expect(result.completed_quote).toBeNull();
  });
  it("is unavailable when the answer has no completion field (never a move)", async () => {
    const { tech_completed: _omit, ...old } = answer();
    expect(await assessJobStart(job(), "key", aiReply(old))).toMatchObject({ decision: "unavailable" });
  });
  it("asks the AI for the completion with a strict schema", async () => {
    const fetcher = aiReply(answer());
    await assessJobStart(job(), "key", fetcher);
    const schema = JSON.parse(fetcher.mock.calls[0][1].body).response_format.json_schema.schema;
    expect(schema.required).toEqual(expect.arrayContaining(["tech_completed", "tech_completed_items"]));
  });
  it.each([["Job done", true], ["finished", true], ["almost done", false], ["done?", false], ["will be done", false], ["coming back to finish", false]])("completion wording %s -> %s", (words, expected) => {
    expect(isCompletedWording(words as string)).toBe(expected);
  });
});

// The first live run (2026-12-04) moved two leads on quotes like these.
describe("regressions from the first live run", () => {
  it("never counts a customer's payment question or first enquiry as contact", async () => {
    const customer = [text("customer", "Good morning I had a question about your payment method. Do you guys do zelle or cash? I just want to know for tomorrow.", "2026-12-03T12:00:00Z"),
      text("customer", "Hey , i was looking to get some lights installed", "2026-12-03T12:10:00Z")];
    const result = await assessJobStart(job({ customer_messages: customer }), "key", aiReply(answer({ customer_items: [2, 3] })));
    expect(result.customer_quote).toBeNull();
  });
  it("never counts a technician line about another customer", async () => {
    const tech = [text("agent", "*Customer # 9* Carol, 5 Oak St", "2026-12-03T10:00:00Z"),
      text("customer", "So we agreed that I would be there at nine in the morning on Saturday.", "2026-12-03T11:00:00Z")];
    const result = await assessJobStart(job({ tech_messages: tech }), "key", aiReply(answer({ tech_items: [1] })));
    expect(result.tech_quote).toBeNull();
  });
  it("never counts a technician line when the chat never names this customer", async () => {
    const tech = [text("customer", "On my way now", "2026-12-03T11:00:00Z")];
    const items = buildJobStartTranscript(job({ tech_messages: tech }));
    expect(items[0].about).toBe("unknown");
    expect(techConfirms(items[0])).toBe(false);
  });
  it("counts a technician line after this customer was named", () => {
    const tech = [text("agent", "Alice at 1 Main St, did you reach her?", "2026-12-03T10:00:00Z"), text("customer", "Yes talked to her, on my way", "2026-12-03T11:00:00Z")];
    const items = buildJobStartTranscript(job({ tech_messages: tech }));
    expect(items[1].about).toBe("this_job");
    expect(techConfirms(items[1])).toBe(true);
  });
  it("does not treat a dispatch reaction, a call plan or estimate preparation as contact", () => {
    const items = buildJobStartTranscript(job({ tech_messages: [
      text("agent", "Alice Example, please confirm the details", "2026-12-03T10:00:00Z"),
      text("customer", "👍 to “Call Alice when you arrive”", "2026-12-03T11:00:00Z"),
      text("customer", "When I finish with the call, I send them off.", "2026-12-03T14:00:00Z"),
      text("customer", "I need to know what type of lights you want to install.", "2026-12-03T14:10:00Z"),
      text("customer", "I quoted Alice $150 and she asked about parts.", "2026-12-03T14:20:00Z"),
    ], customer_messages: [] }));
    expect(items).toHaveLength(4);
    expect(items.filter(techConfirms).map((item) => item.text)).toEqual(["I quoted Alice $150 and she asked about parts."]);
  });
  it("only takes the named job's clause from a mixed technician update", async () => {
    const mixed = text("customer", "Alice's job is done and Carol canceled", "2026-12-03T18:00:00Z");
    const result = await assessJobStart(job({ tech_messages: [mixed], customer_messages: [] }), "key",
      aiReply(answer({ tech_confirms: false, customer_confirms: false, tech_completed: true, tech_completed_items: [0] })));
    expect(result.evidence?.tech_completed).toMatchObject({ message_id: mixed.id, quote: "Alice's job is done" });
    const forCarol = await assessJobStart(job({ customer_name: "Carol", job_id: "SYN-C", other_jobs: [{ job_id: "SYN-A", customer_name: "Alice" }],
      tech_messages: [mixed], customer_messages: [] }), "key", aiReply(answer({
      tech_confirms: false, customer_confirms: false, tech_completed: true, tech_completed_items: [0], blocked: true, block_items: [1],
    })));
    expect(forCarol).toMatchObject({ completed_quote: null, block_quote: "Carol canceled" });
  });
  it("attributes a mixed update to the right job when the technician names the locations", async () => {
    const mixed = text("customer", "Eastville job is done the client in Westville just canceled on me", "2026-12-03T18:00:00Z");
    const result = await assessJobStart(job({ city: "Eastville", other_jobs: [{ job_id: "SYN-C", customer_name: "Carol", city: "Westville" }],
      tech_messages: [mixed], customer_messages: [] }), "key",
      aiReply(answer({ tech_confirms: false, customer_confirms: false, tech_completed: true, tech_completed_items: [0] })));
    expect(result).toMatchObject({ completed_quote: "Eastville job is done", block_quote: null });
  });
  it("counts a short yes only right after we asked whether the technician reached the customer", () => {
    const asked = buildJobStartTranscript(job({ customer_messages: [text("agent", "Did the technician call you?", "2026-12-03T13:00:00Z"), text("customer", "Yes", "2026-12-03T13:05:00Z")] }));
    expect(customerConfirms(asked.at(-1)!, asked)).toBe(true);
    const other = buildJobStartTranscript(job({ customer_messages: [text("agent", "Do you want the morning slot?", "2026-12-03T13:00:00Z"), text("customer", "Yes", "2026-12-03T13:05:00Z")] }));
    expect(customerConfirms(other.at(-1)!, other)).toBe(false);
  });
  it("never counts a request about the coming visit, or a technician's bare job acceptance", () => {
    const customer = buildJobStartTranscript(job({ customer_messages: [text("customer", "Great, see you tomorrow after 11a. Please call me when you're on the way!", "2026-12-03T13:05:00Z")] }));
    expect(customerConfirms(customer.at(-1)!, customer)).toBe(false);
    const tech = buildJobStartTranscript(job({ tech_messages: [text("agent", "Alice, 1 Main St, confirm you got the details", "2026-12-03T10:00:00Z"), text("customer", "Confirm", "2026-12-03T10:05:00Z")] }));
    expect(techConfirms(tech[1])).toBe(false);
    const parts = buildJobStartTranscript(job({ tech_messages: [text("agent", "Alice, 1 Main St update?", "2026-12-03T10:00:00Z"), text("customer", "Waiting on parts to arrive", "2026-12-03T10:05:00Z")] }));
    expect(techConfirms(parts[1])).toBe(false);
  });
  it("matches names, job IDs and street numbers as whole words", () => {
    expect(mentions("Talked to alice", { customer_name: "Alice Sample", job_id: null })).toBe(true);
    expect(mentions("Malice in the system", { customer_name: "Alice Sample", job_id: null })).toBe(false);
    expect(mentions("going to 1 main st", { customer_name: null, job_id: null, address: "1 Main St, Miami" })).toBe(true);
    expect(mentions("job ld-abc123 done", { customer_name: null, job_id: "LD-ABC123" })).toBe(true);
  });
});

describe("batch parsing", () => {
  it("rejects malformed batches", () => {
    expect(() => parseJobStartBatch({ mode: "automatic", rows: [] })).toThrow();
    expect(() => parseJobStartBatch({ mode: "on", rows: [{ lead_id: "x" }] })).toThrow();
    expect(() => parseJobStartBatch({ mode: "on", rows: [job()] })).toThrow("Missing configuration revision");
    expect(parseJobStartBatch({ mode: "off", rows: [] }).rows).toEqual([]);
    expect(parseJobStartBatch({ mode: "trial", config_changed_at: "2026-12-04T00:00:00Z", rows: [job()] }).rows).toHaveLength(1);
  });
});

describe("worker handler", () => {
  const db = (rows: JobStartCheck[], finishError: { message: string } | null = null) => {
    const calls: { name: string; input?: Record<string, unknown> }[] = [];
    const client: JobStartDb = { rpc: (name, args) => {
      calls.push({ name, input: args?.p_input });
      if (name === "claim_job_start_checks") return Promise.resolve({ data: { mode: "on", config_changed_at: "2026-12-04T00:00:00Z", rows }, error: null });
      return Promise.resolve({ data: finishError ? null : true, error: finishError });
    } };
    return { client, calls };
  };
  const post = () => new Request("http://worker", { method: "POST" });

  it("refuses unauthenticated calls", async () => {
    const response = await createJobStartHandler({ authenticate: async () => null, assess: vi.fn() })(post());
    expect(response.status).toBe(401);
  });
  it("hands each result to finish with the claim's lease and revision", async () => {
    const { client, calls } = db([job()]);
    const assess = vi.fn().mockResolvedValue({ decision: "checked", reason: "ok", tech_quote: "a", customer_quote: "b" });
    const response = await createJobStartHandler({ authenticate: async () => client, assess })(post());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ mode: "on", total: 1, saved: 1, failed: 0, stale: 0 });
    expect(calls[1]).toMatchObject({ name: "finish_job_start_check", input: { lead_id: job().lead_id, lease: job().lease, generation: 1, config_changed_at: "2026-12-04T00:00:00Z" } });
  });
  it("stops calling the provider after a 429 and reports failure", async () => {
    const { client } = db([job(), job({ lead_id: "16500000-0000-4000-8000-0000000000c1" })]);
    const assess = vi.fn().mockResolvedValue({ decision: "unavailable", reason: "rate", provider_status: 429 });
    const response = await createJobStartHandler({ authenticate: async () => client, assess })(post());
    expect(assess).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(503);
  });
  it("reports a failed save as a failure, not success", async () => {
    const { client } = db([job()], { message: "db down" });
    const response = await createJobStartHandler({ authenticate: async () => client, assess: vi.fn().mockResolvedValue({ decision: "checked", reason: "ok" }) })(post());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ saved: 0, failed: 1 });
  });
});

// Accuracy review 2026-12-09: the AI moved jobs on these customer replies. Synthetic
// wording shaped like the real chats (no customer data).
describe("customer rule after the 2026-12-09 review", () => {
  const chat = (...lines: [sender: "customer" | "agent", body: string][]) =>
    buildJobStartTranscript(job({ customer_messages: lines.map(([sender, body], i) => text(sender, body, `2026-12-03T1${i}:00:00Z`)) }));
  const last = (items: ReturnType<typeof chat>) => customerConfirms(items.at(-1)!, items);

  it.each([
    ["Ok thx", "Serge, my guy will be there today between 9 to 11 am and he will call you before arriving."],
    ["Ok", "Daniel, we'll be there tomorrow between 7-9am and will call you before arriving, thanks"],
    ["Ok", "Sound good. I will update with the schedule for tomorrow shortly"],
    ["Okay, great!", "You can pay through zelle."],
    ["Ok.", "Yes, you can pay via Zelle to my guy once the job has been completed."],
  ])("a bare %j after our message %j is not a confirmation", (reply, ours) => {
    expect(last(chat(["agent", ours], ["customer", reply]))).toBe(false);
  });
  it("a bare Ok is not a confirmation even after our question", () => {
    expect(last(chat(["agent", "Did my guy visit you?"], ["customer", "Ok"]))).toBe(false);
  });
  it("a delivery arriving is not the technician arriving", () => {
    expect(last(chat(["customer", "They didn't have it, Amazon arrived late while the post office was already out"]))).toBe(false);
    expect(last(chat(["customer", "The package arrived"]))).toBe(false);
  });
  it.each([
    ["Yes he is there", "Did my guy call and visit you?"],
    ["Yes. Thanks. They are working.", "Hi, did my guy visit you?"],
    ["Yes your guys were here yesterday evening", "Hi, did my guy visit you?"],
    ["He just called me", "Hello"],
    ["The tech arrived", "Hello"],
  ])("still counts %j", (reply, ours) => {
    expect(last(chat(["agent", ours], ["customer", reply]))).toBe(true);
  });
  it("a short yes counts only after our question, not after our announcement", () => {
    expect(last(chat(["agent", "Did the technician call you?"], ["customer", "Yes"]))).toBe(true);
    expect(last(chat(["agent", "My guy will call you before he comes, is that ok?"], ["customer", "Yes"]))).toBe(false);
  });
  it("the AI's customer quote is dropped when it is only an acknowledgement", async () => {
    const customer = [text("agent", "Did my guy visit you?", "2026-12-03T12:00:00Z"), text("customer", "Okay, great!", "2026-12-03T12:05:00Z")];
    const result = await assessJobStart(job({ customer_messages: customer }), "key", aiReply(answer({ customer_confirms: true, customer_items: [1] })));
    expect(result.customer_quote).toBeNull();
  });
  it("the acknowledgement list matches the server's", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync("supabase/migrations/20261231002300_ai_job_customer_rule_and_trial_approvals.sql", "utf8");
    const ts = readFileSync("supabase/functions/_shared/job-start.ts", "utf8");
    const list = (source: string, start: string) => source.slice(source.indexOf(start) + start.length).split(")")[0].split("|").sort();
    expect(list(ts, "ACKNOWLEDGEMENT_ONLY = /^(?:(?:")).toEqual(list(sql, "~ '^((")); 
    for (const words of ["Ok", "Ok thx", "Okay, great!", "Thank you!", "sure, will do", "👍"]) expect(isAcknowledgementOnly(words)).toBe(true);
    for (const words of ["Yes", "Yes he is there", "Ok he just called me"]) expect(isAcknowledgementOnly(words)).toBe(false);
  });
});

// Trial review 2026-12-11 (read-only, production): noise found in 101 checked jobs.
// Synthetic wording shaped like the real chats (no customer data).
describe("trial review 2026-12-11", () => {
  const completedAnswer = (ids: number[]) => answer({ tech_confirms: false, tech_items: [], customer_confirms: false, customer_items: [], tech_completed: true, tech_completed_items: ids });

  it.each([
    ["Job completed. They paid venmo if you have that", true],
    ["Project complete.\nAll went well and I've sent over your cut.", true],
    ["I've sent over your cut", true],
    ["Sent you our share", true],
    ["It's done but they wrote a check", true],
    ["I will send your cut tonight", false],
    ["No, they said they already have it done by other company", false],
    ["Done. Will come back tomorrow for the rest", false],
    ["If it's done let me know", false],
    ["Done? Let me know", false],
    ["Done when the parts come", false],
  ])("completion wording %j -> %s", (words, expected) => {
    expect(isCompletedWording(words as string)).toBe(expected);
  });

  it("rejects an imperative and limits a bare Done to an explicit same-job completion question", () => {
    expect(isCompletedWording("Finish")).toBe(false);
    const withPrevious = (previous: string) => buildJobStartTranscript(job({ tech_messages: [
      text("agent", previous, "2026-12-03T17:55:00Z"), text("customer", "Done", "2026-12-03T18:00:00Z"),
    ] }));
    const clear = withPrevious("Is Alice's repair done?");
    expect(techCompleted(clear[1], clear)).toBe(true);
    const vague = withPrevious("Alice: did you get the photos?");
    expect(techCompleted(vague[1], vague)).toBe(false);
  });

  const details = (phone: string, tag: number) => `*Customer # ${tag}*\nCustomer name: Synthetic\nCustomer number: ${phone}`;
  it("ties an explicit technician update to the dispatched job without treating the dispatch as a completion question", () => {
    const items = buildJobStartTranscript(job({
      customer_name: "Zed Example", address: null, customer_phone: "(555) 010-2000",
      tech_details: text("agent", details("555-010-2000", 7), "2026-12-01T09:00:00Z"),
      tech_messages: [text("customer", "Completed the repair", "2026-12-03T18:00:00Z")], customer_messages: [],
    }));
    expect(items.map((item) => [item.from, item.about])).toEqual([["our_team", "this_job"], ["technician", "this_job"]]);
    expect(techCompleted(items[1])).toBe(true);
  });
  it("follows the job's Customer # tag and another job's tag", () => {
    const items = buildJobStartTranscript(job({
      customer_name: "Zed Example", address: null, customer_phone: "5550102000",
      other_jobs: [{ job_id: "SYN-Q", customer_name: "Quinn Other", customer_phone: "5550109999", address: null }],
      tech_messages: [
        text("agent", details("5550102000", 7), "2026-12-01T09:00:00Z"),
        text("agent", details("5550109999", 8), "2026-12-01T10:00:00Z"),
        text("customer", "Received", "2026-12-01T10:05:00Z"),
        text("customer", "Job #7 done", "2026-12-03T18:00:00Z"),
        text("customer", "#8 doesnt answer", "2026-12-03T19:00:00Z"),
      ], customer_messages: [],
    }));
    expect(items.map((item) => item.about)).toEqual(["this_job", "other_job", "other_job", "this_job", "other_job"]);
  });
  it("never sends phones or addresses of other jobs to the AI", async () => {
    const fetcher = aiReply(answer());
    await assessJobStart(job({ customer_phone: "5550102000", other_jobs: [{ job_id: "SYN-Q", customer_name: "Quinn", customer_phone: "5550109999", address: "9 Elm St" }] }), "key", fetcher);
    const body = fetcher.mock.calls[0][1].body as string;
    expect(JSON.parse(JSON.parse(body).messages[1].content).otherJobs).toEqual([{ job_id: "SYN-Q", customer_name: "Quinn" }]);
    expect(body).not.toContain("5550109999");
    expect(body).not.toContain("9 Elm St");
    expect(body).not.toContain("5550102000");
  });
  it("marks a technician problem from a part of his chat that names no job", async () => {
    const unknown = await assessJobStart(job({ tech_messages: [text("customer", "I've got crews but they're not always responsive", "2026-12-03T18:00:00Z")], customer_messages: [] }), "key",
      aiReply(answer({ tech_confirms: false, tech_items: [], customer_confirms: false, customer_items: [], blocked: true, block_items: [0] })));
    expect(unknown).toMatchObject({ block_side: "technician", block_about: "unknown" });
    const named = await assessJobStart(job({ tech_messages: [text("customer", "Alice doesnt answer", "2026-12-03T18:00:00Z")], customer_messages: [] }), "key",
      aiReply(answer({ tech_confirms: false, tech_items: [], customer_confirms: false, customer_items: [], blocked: true, block_items: [0] })));
    expect(named).toMatchObject({ block_side: "technician", block_about: "this_job" });
  });
  it("records why a claim was not counted", async () => {
    const result = await assessJobStart(job({ tech_messages: [text("customer", "Completed", "2026-12-03T18:00:00Z")], customer_messages: [] }), "key", aiReply(completedAnswer([0])));
    expect(result.completed_quote).toBeNull();
    expect(result.rejected).toEqual(expect.arrayContaining([{ claim: "tech_completed", why: "not_tied_to_this_job" }]));
  });
  it("keeps the details message and customer phone when parsing a batch", () => {
    const parsed = parseJobStartBatch({ mode: "trial", config_changed_at: "2026-12-04T00:00:00Z",
      rows: [{ ...job(), customer_phone: "5550102000", tech_details: text("agent", details("5550102000", 7), "2026-12-01T09:00:00Z") }] });
    expect(parsed.rows[0]).toMatchObject({ customer_phone: "5550102000", tech_details: { sender: "agent", kind: "text" } });
  });
});

// Manager's request (2026-12-19, migration 20261231002900): a call is contact (Tech
// Conversate Cx), not work. Job in Progress needs the work to have started. (An
// emergency flag was proposed and dropped the same day: a problem moves nothing.)
describe("work started (20261231002900)", () => {
  it.each([
    ["I'm here at Alice's", true],
    ["Arrived at Alice", true],
    ["Started the job at Alice", true],
    ["On site at Alice now", true],
    ["He is here", true],
    ["The tech arrived", true],
    ["Working on it now at Alice", true],
    ["I'm here. Will send pics later", true],
    ["Talked to Alice, heading there now", false],
    ["On my way to Alice", false],
    ["He called me this morning", false],
    ["Will start at 3", false],
    ["I'll be there tomorrow", false],
    ["He is not here yet", false],
    ["Can't come today, it's raining", false],
    ["Started raining, can't make it", false],
    ["Family emergency, he is not coming", false],
    ["My mother passed away, postpone please", false],
    ["Is he there?", false],
    ["When he arrived I was out", false],
  ])("started wording %j -> %s", (words, expected) => {
    expect(isStartedWording(words as string)).toBe(expected);
  });

  it("uses 'almost done' as progress when the model cited it as completion or contact", async () => {
    const reply = text("customer", "Yes he is almost done", "2026-12-03T15:00:00Z");
    const result = await assessJobStart(job({ tech_messages: [], customer_messages: [reply] }), "key",
      aiReply(answer({ tech_confirms: false, tech_items: [], customer_items: [0], tech_completed: true, tech_completed_items: [0] })));
    expect(result).toMatchObject({ started_quote: reply.text, started_side: "customer", completed_quote: null,
      evidence: { work_started: { message_id: reply.id, at: reply.message_time } } });
    expect(isStartedWording("He will be almost done when you get back")).toBe(false);
    expect(isStartedWording("The package arrived")).toBe(false);
  });
  it("holds a positive result when a later explicit customer cancellation was not cited", async () => {
    const result = await assessJobStart(job({ tech_messages: [], customer_messages: [
      text("customer", "He is on site now", "2026-12-03T15:00:00Z"),
      text("customer", "Please cancel", "2026-12-03T16:00:00Z"),
    ] }), "key", aiReply(answer({ tech_confirms: false, customer_confirms: false, work_started: true, started_items: [0] })));
    expect(result).toMatchObject({ started_quote: "He is on site now", blocked: true, block_quote: "Please cancel" });
  });

  const startedAnswer = (items: number[], extra: object = {}) =>
    answer({ tech_confirms: false, tech_items: [], customer_confirms: false, customer_items: [], work_started: true, started_items: items, ...extra });

  it("returns the technician's own 'arrived' words as work started", async () => {
    const result = await assessJobStart(job({ tech_messages: [text("customer", "Arrived at Alice, starting now", "2026-12-03T15:00:00Z")], customer_messages: [] }), "key",
      aiReply(startedAnswer([0])));
    expect(result).toMatchObject({ started_quote: "Arrived at Alice, starting now", started_side: "technician", claims: { work_started: true } });
  });
  it("falls back to the customer's words when the technician's do not count", async () => {
    const result = await assessJobStart(job({ tech_messages: [], customer_messages: [text("customer", "He is here", "2026-12-03T15:00:00Z")] }), "key",
      aiReply(startedAnswer([0])));
    expect(result).toMatchObject({ started_quote: "He is here", started_side: "customer" });
  });
  it("never counts a call or 'on my way' as work started, and says why", async () => {
    const result = await assessJobStart(job(), "key", aiReply(startedAnswer([1, 3])));
    expect(result.started_quote).toBeNull();
    expect(result.started_side).toBeNull();
    expect(result.rejected).toEqual([{ claim: "work_started", why: "not_started_wording" }]);
    expect(result.reason).toBe("Not counted: the words did not clearly say the work on this job has started.");
  });
  it("never counts another job's arrival", async () => {
    const result = await assessJobStart(job({ tech_messages: [text("customer", "Arrived at Carol", "2026-12-03T15:00:00Z")], customer_messages: [] }), "key",
      aiReply(startedAnswer([0])));
    expect(result.started_quote).toBeNull();
    expect(result.rejected).toEqual([{ claim: "work_started", why: "not_tied_to_this_job" }]);
  });
  it("a postponement (e.g. a family emergency) is a plain problem with the person's own words, no extra kind", async () => {
    const result = await assessJobStart(job({ customer_messages: [text("customer", "Family emergency, please postpone", "2026-12-03T16:00:00Z")] }), "key",
      aiReply(answer({ customer_confirms: false, customer_items: [], blocked: true, block_items: [2] })));
    expect(result).toMatchObject({ blocked: true, block_quote: "Family emergency, please postpone", block_side: "customer" });
    expect(result).not.toHaveProperty("block_kind");
  });
  it("asks the AI for work_started and started_items, and no emergency kind", async () => {
    const fetcher = aiReply(answer());
    await assessJobStart(job(), "key", fetcher);
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    const schema = body.response_format.json_schema.schema;
    expect(schema.required).toEqual(expect.arrayContaining(["work_started", "started_items"]));
    expect(schema.required).not.toContain("block_kind");
    expect(schema.properties).not.toHaveProperty("block_kind");
    expect(body.messages[0].content).not.toMatch(/emergency|funeral/i);
  });
  it("an answer with the wrong type for work_started is invalid", async () => {
    expect(await assessJobStart(job(), "key", aiReply(answer({ work_started: "yes" })))).toMatchObject({ decision: "unavailable" });
  });
});
