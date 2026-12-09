import { expect, it } from "vitest";
import { aiMoveQuotes, aiStatusTitle } from "./ai-status";

it("reads the customer's and the technician's words from the AI's log line", () => {
  expect(aiMoveQuotes('AI moved LD-1 to Job in Progress. Customer said: "Yes he came, "really" early". Technician said: "On site". Agreed schedule unchanged.'))
    .toEqual([{ speaker: "Customer", text: 'Yes he came, "really" early' }, { speaker: "Technician", text: "On site" }]);
});

it("reads the technician's completion words", () => {
  expect(aiMoveQuotes('AI moved LD-2 to Payment Pending. Technician said: "Job done, all good". Agreed schedule unchanged.'))
    .toEqual([{ speaker: "Technician", text: "Job done, all good" }]);
});

it.each([null, undefined, "", "Moved after review.", 'Customer said: "".'])("returns no quotes for %o", (message) => {
  expect(aiMoveQuotes(message)).toEqual([]);
});

it("titles only the statuses the AI sets", () => {
  expect(aiStatusTitle({ status: "payment_pending", status_source: "ai" })).toMatch(/technician said the job is completed/);
  expect(aiStatusTitle({ status: "paid", status_source: "ai" })).toBeNull();
  expect(aiStatusTitle({ status: "job_in_progress", status_source: null })).toBeNull();
});
