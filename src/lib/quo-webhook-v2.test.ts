import { expect, it } from "vitest";
import { adaptQuoWebhookPayload, normalizeQuoContactPayload, normalizeQuoPayload } from "../../supabase/functions/_shared/quo-ai";

// Synthetic payloads in the shape Quo's webhooks API 2026-03-30 sends (seen 2026-12-07).
const context = { conversationId: "CNsynthetic", orgId: "ORsynthetic", phoneNumberId: "PNsynthetic", userId: "USsynthetic" };
const v2 = (type: string, resource: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ id: `EV-${type}`, type, apiVersion: "2026-03-30", createdAt: "2026-12-07T14:40:00Z",
    data: { resource, context: { ...context, ...extra }, links: { quo: "https://synthetic.invalid" } } });
const normalize = (payload: Record<string, unknown>) => normalizeQuoPayload(adaptQuoWebhookPayload(payload, payload.type as string), payload.type as string);

it("reads an incoming text from the new format: customer is the sender", () => {
  const { message, conversation } = normalize(v2("message.received",
    { id: "ACin", direction: "incoming", text: "Synthetic yes please come at 10", media: [], status: "received", createdAt: "2026-12-07T14:39:00Z" },
    { senderIdentifier: "+15550100001", recipientIdentifiers: ["+15550100999"] }));
  expect(message).toMatchObject({ id: "ACin", conversationId: "CNsynthetic", phoneNumberId: "PNsynthetic", direction: "inbound", sender: "customer",
    from: "+15550100001", text: "Synthetic yes please come at 10", createdAt: "2026-12-07T14:39:00Z" });
  expect(conversation.customerNumber).toBe("+15550100001");
});

it("reads an outgoing text from the new format: customer is the recipient", () => {
  const { message, conversation } = normalize(v2("message.delivered",
    { id: "ACout", direction: "outgoing", text: "Synthetic tech is on the way", media: [], status: "delivered", createdAt: "2026-12-07T14:41:00Z" },
    { senderIdentifier: "+15550100999", recipientIdentifiers: ["+15550100001"] }));
  expect(message).toMatchObject({ id: "ACout", direction: "outbound", sender: "agent", text: "Synthetic tech is on the way" });
  expect(conversation.customerNumber).toBe("+15550100001");
});

it("reads calls, transcripts, summaries and recordings with the external number as the customer", () => {
  const participants = { external: ["+15550100001"], workspace: ["+15550100999"], resolution: "available" };
  const call = normalize(v2("call.completed", { id: "ACcall", direction: "outgoing", status: "answered", duration: 61, createdAt: "2026-12-07T14:30:00Z" }, { participants }));
  expect(call.message).toMatchObject({ id: "ACcall:call.completed", direction: "outbound", conversationId: "CNsynthetic" });
  expect(call.conversation.customerNumber).toBe("+15550100001");
  const transcript = normalize(v2("call.transcript.completed",
    { callId: "ACcall", processingStatus: "completed", duration: 61, dialogue: [{ content: "Synthetic hello", identifier: "+15550100001", userId: null, start: 0, end: 1 }] }, { participants }));
  expect(transcript.message.id).toBe("ACcall:call.transcript.completed");
  expect(transcript.message.text).toContain("Customer: Synthetic hello");
  expect(transcript.conversation.customerNumber).toBe("+15550100001");
  const summary = normalize(v2("call.summary.completed", { callId: "ACcall", summary: ["Synthetic customer", "confirmed 10am"], nextSteps: [], processingStatus: "completed" }, { participants }));
  expect(summary.message.text).toContain("Call summary: Synthetic customer confirmed 10am");
  const recording = normalize(v2("call.recording.completed", { id: "ACcall", direction: "incoming", recordings: [{ id: "RE1", url: "https://synthetic.invalid/r.mp3", duration: 61, type: "audio", startTime: "x" }] }, { participants }));
  expect(recording.message.media).toEqual([{ type: "audio", url: "https://synthetic.invalid/r.mp3" }]);
});

it("reads contact updates from the new format", () => {
  const payload = v2("contact.updated", { id: "CTsynthetic", firstName: "Synthetic", lastName: "Person", phoneNumbers: [{ name: "mobile", value: "+15550100001" }] });
  expect(normalizeQuoContactPayload(adaptQuoWebhookPayload(payload, "contact.updated"))).toMatchObject({ name: "Synthetic Person", phoneNumbers: ["+15550100001"] });
});

it("leaves the older format untouched", () => {
  const old = { type: "message.received", data: { object: { object: "message", id: "ACold", conversationId: "CNold", direction: "incoming", from: "+15550100001", to: ["+15550100999"], text: "Old" } } };
  expect(adaptQuoWebhookPayload(old, "message.received")).toBe(old);
  expect(normalizeQuoPayload(old, "message.received").message.id).toBe("ACold");
});
