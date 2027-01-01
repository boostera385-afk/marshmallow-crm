import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  AUTO_DELETE_STATUSES,
  buildSlackReport,
  createSupportRequestHandler,
  postToSlackWebhook,
  runSupportRequestCleanup,
  type RequestDeps,
  type SupportRequest,
  type NewReport,
} from "../../supabase/functions/_shared/support-requests";

const USER = "00000000-0000-4000-8000-000000000001";
const REPORT_ID = "00000000-0000-4000-8000-0000000000aa";
const PNG = `data:image/png;base64,${btoa("synthetic-png-bytes")}`;
const request = (body: unknown) => new Request("https://synthetic.invalid", { method: "POST", body: JSON.stringify(body) });

function makeReport(row: Partial<SupportRequest> = {}): SupportRequest {
  return {
    id: REPORT_ID, ref: 42, kind: "issue", message: "Save button spins forever", is_urgent: false, status: "new",
    source: "crm", page_path: "/leads", page_title: "Leads", app_version: null, screenshot_paths: [],
    created_by: USER, reporter_name: "Sam Tester", reporter_email: "sam@example.invalid", reporter_role: "customer_service",
    slack_status: "pending", created_at: "2026-12-10T10:00:00Z", ...row,
  };
}

function setup(overrides: Partial<RequestDeps> = {}, role = "customer_service") {
  let stored: SupportRequest | null = null;
  const deps: RequestDeps = {
    authenticate: vi.fn(async () => ({ userId: USER })),
    getReporter: vi.fn(async () => ({ name: "Sam Tester", email: "sam@example.invalid", role })),
    countRecent: vi.fn(async () => 0),
    insertReport: vi.fn(async (row: NewReport) => (stored = makeReport({ ...row, status: "new" }))),
    getReport: vi.fn(async () => stored ?? makeReport()),
    updateReport: vi.fn(async (_id, patch) => (stored = { ...(stored ?? makeReport()), ...patch } as SupportRequest)),
    uploadScreenshot: vi.fn(async () => undefined),
    postSlack: vi.fn(async () => ({ status: "sent" as const })),
    listClosed: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, screenshot_paths: [`u/${id}/1.png`] }))),
    removeFiles: vi.fn(async () => undefined),
    deleteClosed: vi.fn(async (ids: string[]) => ids.map((_, index) => 12 - index)),
    logDeletion: vi.fn(async () => undefined),
    crmBaseUrl: "https://crm.example",
    now: () => new Date("2026-12-10T12:00:00Z"),
    ...overrides,
  };
  return { deps, handler: createSupportRequestHandler(deps) };
}

describe("support request submit", () => {
  it("saves the request with the verified sender, not body fields, then alerts Slack", async () => {
    const { deps, handler } = setup();
    const response = await handler(request({
      action: "submit", kind: "issue", source: "crm", message: "  Save button spins forever  ", urgent: true,
      pagePath: "https://crm.example/leads?phone=4155550123#x", pageTitle: "Leads",
      created_by: "someone-else", reporter_name: "Fake", reporter_role: "admin",
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, ref: 42, slack: "sent" });
    expect(deps.insertReport).toHaveBeenCalledWith(expect.objectContaining({
      created_by: USER, reporter_name: "Sam Tester", reporter_role: "customer_service",
      message: "Save button spins forever", is_urgent: true, page_path: "/leads",
    }));
    expect(deps.postSlack).toHaveBeenCalledTimes(1);
    expect(deps.updateReport).toHaveBeenLastCalledWith(REPORT_ID, { slack_status: "sent", slack_error: null });
  });

  it("requires a signed-in user and writes nothing otherwise", async () => {
    const { deps, handler } = setup({ authenticate: vi.fn(async () => ({ userId: "" })) });
    expect((await handler(request({ action: "submit", kind: "issue", source: "crm", message: "hello" }))).status).toBe(401);
    expect(deps.insertReport).not.toHaveBeenCalled();
    expect(deps.postSlack).not.toHaveBeenCalled();
  });

  it.each([
    [{ kind: "bug", message: "hello there" }],
    [{ kind: "issue", message: "hi" }],
    [{ kind: "issue", message: "x".repeat(4001) }],
    [{ kind: "issue", message: "hello there", screenshots: [PNG, PNG, PNG, PNG] }],
    [{ kind: "issue", message: "hello there", screenshots: ["data:text/html;base64,PGgxPg=="] }],
  ])("rejects invalid input %j without saving", async (fields) => {
    const { deps, handler } = setup();
    expect((await handler(request({ action: "submit", source: "crm", ...fields }))).status).toBe(400);
    expect(deps.insertReport).not.toHaveBeenCalled();
  });

  it("rate-limits bursts from the same user", async () => {
    const { deps, handler } = setup({ countRecent: vi.fn(async () => 5) });
    expect((await handler(request({ action: "submit", kind: "feature", source: "crm", message: "Dark mode please" }))).status).toBe(429);
    expect(deps.countRecent).toHaveBeenCalledWith(USER, "2026-12-10T11:50:00.000Z");
    expect(deps.insertReport).not.toHaveBeenCalled();
  });

  it("reports success when Slack fails after the save, and records the failure for a resend", async () => {
    const { deps, handler } = setup({ postSlack: vi.fn(async () => { throw new Error("network down"); }) });
    const response = await handler(request({ action: "submit", kind: "issue", source: "donut", message: "Donut froze" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, slack: "failed" });
    expect(deps.updateReport).toHaveBeenLastCalledWith(REPORT_ID, { slack_status: "failed", slack_error: "network down" });
  });

  it("stores screenshots privately under the sender's folder and keeps the request if one upload fails", async () => {
    const upload = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("storage busy"));
    const { deps, handler } = setup({ uploadScreenshot: upload });
    const response = await handler(request({ action: "submit", kind: "issue", source: "crm", message: "Map is blank", screenshots: [PNG, PNG] }));
    expect(await response.json()).toMatchObject({ ok: true, screenshotsSaved: 1, screenshotsFailed: 1 });
    expect(upload).toHaveBeenCalledWith(`${USER}/${REPORT_ID}/1.png`, expect.any(Uint8Array), "image/png");
    expect(deps.updateReport).toHaveBeenCalledWith(REPORT_ID, { screenshot_paths: [`${USER}/${REPORT_ID}/1.png`] });
    const slackMessage = JSON.stringify(vi.mocked(deps.postSlack).mock.calls[0][0]);
    expect(slackMessage).toContain("1 screenshot (in CRM)");
    expect(slackMessage).not.toContain("storage");
  });
});

describe("support request review", () => {
  it("lets Admin approve and posts the status change", async () => {
    const { deps, handler } = setup({}, "admin");
    const response = await handler(request({ action: "set_status", id: REPORT_ID, status: "done" }));
    expect(response.status).toBe(200);
    expect(deps.updateReport).toHaveBeenCalledWith(REPORT_ID, expect.objectContaining({
      status: "done", reviewed_by: USER, resolved_at: "2026-12-10T12:00:00.000Z",
    }));
    expect(JSON.stringify(vi.mocked(deps.postSlack).mock.calls[0][0])).toContain("is now *Done*");
  });

  it("requires a reason to reject and saves it with the decision", async () => {
    const { deps, handler } = setup({}, "admin");
    expect((await handler(request({ action: "set_status", id: REPORT_ID, status: "rejected" }))).status).toBe(400);
    expect((await handler(request({ action: "set_status", id: REPORT_ID, status: "rejected", note: "  " }))).status).toBe(400);
    expect(deps.updateReport).not.toHaveBeenCalled();
    const response = await handler(request({ action: "set_status", id: REPORT_ID, status: "rejected", note: "  Already possible from Settings <!here>  " }));
    expect(response.status).toBe(200);
    expect(deps.updateReport).toHaveBeenCalledWith(REPORT_ID, expect.objectContaining({ status: "rejected", review_note: "Already possible from Settings <!here>" }));
    const slack = JSON.stringify(vi.mocked(deps.postSlack).mock.calls[0][0]);
    expect(slack).toContain("*Reason:* Already possible from Settings &lt;!here&gt;");
    expect(slack).not.toContain("<!here>");
  });

  it("saves an optional comment on approve, and none when left empty", async () => {
    const { deps, handler } = setup({}, "admin");
    await handler(request({ action: "set_status", id: REPORT_ID, status: "approved", note: "Will ship this week" }));
    expect(deps.updateReport).toHaveBeenLastCalledWith(REPORT_ID, expect.objectContaining({ status: "approved", review_note: "Will ship this week" }));
    expect(JSON.stringify(vi.mocked(deps.postSlack).mock.calls[0][0])).toContain("*Comment:* Will ship this week");
    await handler(request({ action: "set_status", id: REPORT_ID, status: "in_progress" }));
    expect(deps.updateReport).toHaveBeenLastCalledWith(REPORT_ID, expect.objectContaining({ status: "in_progress", review_note: null }));
  });

  it("rejects an over-long or non-text comment without saving", async () => {
    const { deps, handler } = setup({}, "admin");
    expect((await handler(request({ action: "set_status", id: REPORT_ID, status: "approved", note: "x".repeat(1001) }))).status).toBe(400);
    expect((await handler(request({ action: "set_status", id: REPORT_ID, status: "approved", note: 42 }))).status).toBe(400);
    expect(deps.updateReport).not.toHaveBeenCalled();
  });

  it("clears the close time when a closed request is reopened", async () => {
    const { deps, handler } = setup({ getReport: vi.fn(async () => makeReport({ status: "done" })) }, "admin");
    await handler(request({ action: "set_status", id: REPORT_ID, status: "approved" }));
    expect(deps.updateReport).toHaveBeenCalledWith(REPORT_ID, expect.objectContaining({ status: "approved", resolved_at: null }));
  });

  it.each(["processor", "cs_admin", "customer_service", "opr", "opr_admin"])("denies %s from reviewing", async (role) => {
    const { deps, handler } = setup({}, role);
    expect((await handler(request({ action: "set_status", id: REPORT_ID, status: "approved" }))).status).toBe(403);
    expect((await handler(request({ action: "resend", id: REPORT_ID }))).status).toBe(403);
    expect(deps.updateReport).not.toHaveBeenCalled();
    expect(deps.postSlack).not.toHaveBeenCalled();
  });

  it("rejects unknown statuses and identifiers", async () => {
    const { deps, handler } = setup({}, "admin");
    expect((await handler(request({ action: "set_status", id: REPORT_ID, status: "paid" }))).status).toBe(400);
    expect((await handler(request({ action: "set_status", id: "nope", status: "done" }))).status).toBe(400);
    expect(deps.updateReport).not.toHaveBeenCalled();
  });

  it("keeps a saved status change when the Slack update fails", async () => {
    const { handler } = setup({ postSlack: vi.fn(async () => ({ status: "failed" as const, error: "500" })) }, "admin");
    const response = await handler(request({ action: "set_status", id: REPORT_ID, status: "rejected", note: "Duplicate of #11" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, slack: "failed", report: { status: "rejected" } });
  });

  it("hides backend error details", async () => {
    const { handler } = setup({ getReporter: vi.fn(async () => { throw new Error("relation secret_table missing"); }) });
    const response = await handler(request({ action: "submit", kind: "issue", source: "crm", message: "hello there" }));
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("secret_table");
  });
});

describe("Slack message", () => {
  it("escapes mentions and links typed by users", () => {
    const message = buildSlackReport(makeReport({ message: "<!channel> look <https://evil.example|bank> & more" }), "https://crm.example");
    const text = JSON.stringify(message);
    expect(text).not.toContain("<!channel>");
    expect(text).toContain("&lt;!channel&gt;");
    expect(text).toContain("&amp; more");
    expect(text).toContain("https://crm.example/settings?tab=requests&report=");
  });

  it("does not call Slack when no webhook is configured, and rejects non-Slack URLs", async () => {
    const fetchImpl = vi.fn();
    expect(await postToSlackWebhook(undefined, { text: "x", blocks: [] }, fetchImpl)).toEqual({ status: "not_configured" });
    expect((await postToSlackWebhook("https://evil.example/hook", { text: "x", blocks: [] }, fetchImpl)).status).toBe("failed");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports a Slack error response as failed", async () => {
    const fetchImpl = vi.fn(async () => new Response("invalid_payload", { status: 400 }));
    expect(await postToSlackWebhook("https://hooks.slack.com/services/T/B/X", { text: "x", blocks: [] }, fetchImpl))
      .toEqual({ status: "failed", error: "Slack replied 400: invalid_payload" });
  });
});

describe("deleting requests", () => {
  const A = "00000000-0000-4000-8000-00000000000a";
  const B = "00000000-0000-4000-8000-00000000000b";
  const remove = (ids: unknown) => request({ action: "delete", ids });

  it("lets an Admin delete closed requests: screenshots first, then rows, then the log", async () => {
    const { deps, handler } = setup({}, "admin");
    const response = await handler(remove([A, B, A]));
    expect(await response.json()).toEqual({ ok: true, refs: [11, 12], skipped: 0, logged: true });
    expect(deps.removeFiles).toHaveBeenCalledWith([`u/${A}/1.png`, `u/${B}/1.png`]);
    expect(deps.deleteClosed).toHaveBeenCalledWith([A, B]);
    expect(vi.mocked(deps.removeFiles).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(deps.deleteClosed).mock.invocationCallOrder[0]);
    expect(deps.logDeletion).toHaveBeenCalledWith({ userId: USER, userName: "Sam Tester", refs: [11, 12] });
    expect(deps.postSlack).not.toHaveBeenCalled();
  });

  it.each(["customer_service", "cs_admin", "processor", "opr", "opr_admin"])("refuses %s and touches nothing", async (role) => {
    const { deps, handler } = setup({}, role);
    expect((await handler(remove([A]))).status).toBe(403);
    for (const call of [deps.listClosed, deps.removeFiles, deps.deleteClosed, deps.logDeletion]) expect(call).not.toHaveBeenCalled();
  });

  it("leaves open requests alone and says they were skipped", async () => {
    const { deps, handler } = setup({
      listClosed: vi.fn(async () => [{ id: A, screenshot_paths: [] }]),
      deleteClosed: vi.fn(async () => [7]),
    }, "admin");
    expect(await (await handler(remove([A, B]))).json()).toEqual({ ok: true, refs: [7], skipped: 1, logged: true });
    expect(deps.deleteClosed).toHaveBeenCalledWith([A]);
    expect(deps.removeFiles).not.toHaveBeenCalled();
  });

  it("deletes and logs nothing when every chosen request is open", async () => {
    const { deps, handler } = setup({ listClosed: vi.fn(async () => []) }, "admin");
    expect(await (await handler(remove([A]))).json()).toMatchObject({ refs: [], skipped: 1 });
    expect(deps.deleteClosed).not.toHaveBeenCalled();
    expect(deps.logDeletion).not.toHaveBeenCalled();
  });

  it("keeps the requests when their screenshots cannot be removed", async () => {
    const { deps, handler } = setup({ removeFiles: vi.fn(async () => { throw new Error("storage down"); }) }, "admin");
    const response = await handler(remove([A]));
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain("no requests were deleted");
    expect(deps.deleteClosed).not.toHaveBeenCalled();
  });

  it("does not report a finished delete as failed when only the log fails", async () => {
    const { handler } = setup({ logDeletion: vi.fn(async () => { throw new Error("log down"); }) }, "admin");
    const response = await handler(remove([A]));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, refs: [12], logged: false });
  });

  it.each([[undefined], [[]], ["all"], [["not-an-id"]], [Array.from({ length: 101 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`)]])("rejects invalid input %#", async (ids) => {
    const { deps, handler } = setup({}, "admin");
    expect((await handler(remove(ids))).status).toBe(400);
    expect(deps.listClosed).not.toHaveBeenCalled();
  });
});

describe("10-day clean-up", () => {
  it("covers rejected requests only: Done requests are kept until an Admin deletes them", () => {
    expect(AUTO_DELETE_STATUSES).toEqual(["rejected"]);
    const source = readFileSync("supabase/functions/support-requests-cleanup/index.ts", "utf8");
    expect(source.match(/\.in\("status", \[\.\.\.AUTO_DELETE_STATUSES\]\)/g)).toHaveLength(2);
  });

  const now = new Date("2026-12-20T00:00:00Z");

  it("removes screenshots, then deletes only the expired rows", async () => {
    const listExpired = vi.fn().mockResolvedValueOnce([{ id: "a", screenshot_paths: ["u/a/1.png"] }, { id: "b", screenshot_paths: [] }]);
    const removeFiles = vi.fn(async () => undefined);
    const deleteRows = vi.fn(async (ids: string[]) => ids.length);
    const result = await runSupportRequestCleanup({ listExpired, removeFiles, deleteRows }, { keepDays: 10, now });
    expect(listExpired).toHaveBeenCalledWith("2026-12-10T00:00:00.000Z", 200);
    expect(removeFiles).toHaveBeenCalledWith(["u/a/1.png"]);
    expect(deleteRows).toHaveBeenCalledWith(["a", "b"], "2026-12-10T00:00:00.000Z");
    expect(result).toEqual({ deleted: 2, filesRemoved: 1, batches: 1, stopped: "done" });
  });

  it("keeps the rows when screenshots cannot be removed, so the next run retries", async () => {
    const deleteRows = vi.fn();
    const result = await runSupportRequestCleanup({
      listExpired: vi.fn(async () => [{ id: "a", screenshot_paths: ["u/a/1.png"] }]),
      removeFiles: vi.fn(async () => { throw new Error("storage down"); }),
      deleteRows,
    }, { keepDays: 10, now });
    expect(result.stopped).toBe("files_failed");
    expect(deleteRows).not.toHaveBeenCalled();
  });

  it("does nothing when nothing has expired", async () => {
    const deleteRows = vi.fn();
    const result = await runSupportRequestCleanup({ listExpired: vi.fn(async () => []), removeFiles: vi.fn(), deleteRows }, { keepDays: 10, now });
    expect(result).toEqual({ deleted: 0, filesRemoved: 0, batches: 0, stopped: "done" });
    expect(deleteRows).not.toHaveBeenCalled();
  });
});
