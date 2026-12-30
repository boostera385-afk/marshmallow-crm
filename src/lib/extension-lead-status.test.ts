import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_LEAD_STATUSES, STATUS_LABELS } from "@/lib/constants";
import { aiStatusTitle } from "@/lib/ai-status";

const source = readFileSync("tmp_extension/quo-crm-extension/lead-status.js", "utf8");
const donut = runInNewContext(`${source}; globalThis.DonutLeadStatus`);

afterEach(() => { document.body.innerHTML = ""; });

describe("Donut lead status labels and AI tag match the CRM", () => {
  it.each(ALL_LEAD_STATUSES)("labels %s like the CRM", (status) => {
    expect(donut.label(status)).toBe(STATUS_LABELS[status]);
  });
  it("has no label the CRM does not have", () => {
    expect(Object.keys(donut.LABELS).sort()).toEqual(Object.keys(STATUS_LABELS).sort());
  });
  it.each([
    ["job_in_progress", "status-badge--progress"], ["payment_pending", "status-badge--payment"], ["partial_paid", "status-badge--payment"],
    ["paid", "status-badge--done"], ["urgent_job", "status-badge--urgent"], ["cancelled", "status-badge--cancelled"],
    ["scheduled", "status-badge--scheduled"], ["tech_conversate_cx", "status-badge--scheduled"], ["quote_approved_awaiting", "status-badge--waiting"], ["something_new", "status-badge--default"],
  ])("colours %s with %s", (status, badge) => {
    expect(donut.badgeClass(status)).toBe(badge);
  });
  it.each([null, "", "default"])("keeps Default only for a missing status (%o)", (status) => {
    expect(donut.label(status)).toBe("Default");
  });
  it("shows an unknown future status readably instead of Default", () => {
    expect(donut.label("new_status_x")).toBe("New Status X");
  });
  it.each([
    ["job_in_progress", "ai"], ["payment_pending", "ai"], ["tech_conversate_cx", "ai"], ["tech_conversate_cx", null],
    ["job_in_progress", null], ["payment_pending", null], ["paid", "ai"], ["scheduled", "ai"],
  ])("AI tag text for %s set by %s is the CRM's", (status, source) => {
    expect(donut.aiTitle({ status, statusSource: source })).toBe(aiStatusTitle({ status, status_source: source }));
  });
});

describe("Donut report list", () => {
  function renderHistory(history: unknown[]) {
    const panel = readFileSync("tmp_extension/quo-crm-extension/sidepanel.js", "utf8");
    const render = panel.slice(panel.indexOf("function renderHistoryList("), panel.indexOf("// Lead Form logic"));
    const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    document.body.innerHTML = `<ul id="list"></ul>`;
    const run = runInNewContext(`${source}\n${render}\nrenderHistoryList`, {
      document, reportHistoryList: document.getElementById("list"), escapeHtml, formatCapturedAt: vi.fn(() => "Dec 9"),
    });
    run(history);
  }

  it("shows Job in Progress, Payment Pending and Tech Conversate Cx by name, with the AI tag only on AI-set statuses", () => {
    renderHistory([
      { customerName: "Ann", status: "job_in_progress", statusSource: "ai", jobId: "LD-1", createdAt: "2026-12-09" },
      { customerName: "Ben", status: "payment_pending", statusSource: null, jobId: "LD-2", createdAt: "2026-12-09" },
      { customerName: "Cat", status: "partial_paid", statusSource: null, jobId: "LD-3", createdAt: "2026-12-09" },
      { customerName: "Dan", status: "tech_conversate_cx", statusSource: "ai", jobId: "LD-5", createdAt: "2026-12-19" },
    ]);
    const items = [...document.querySelectorAll("li.history-item")];
    expect(items.map((li) => li.querySelector(".status-badge")!.textContent)).toEqual(["Job in Progress", "Payment Pending", "Partial Paid", "Tech Conversate Cx"]);
    const tag = items[0].querySelector(".ai-status-tag")!;
    expect(tag.textContent).toBe("AI");
    expect(tag.getAttribute("title")).toBe("Set by AI: the work has started (arrived, on site or working)");
    expect(tag.getAttribute("aria-label")).toBe(tag.getAttribute("title"));
    expect(items[1].querySelector(".ai-status-tag")).toBeNull();
    expect(items[2].querySelector(".ai-status-tag")).toBeNull();
    expect(items[3].querySelector(".ai-status-tag")!.getAttribute("title")).toBe("Set by AI: the technician and the customer both said they talked");
  });

  it("escapes lead text", () => {
    renderHistory([{ customerName: "<img src=x onerror=alert(1)>", status: "paid", jobId: "LD-4", createdAt: "2026-12-09" }]);
    expect(document.querySelector("img")).toBeNull();
  });
});

it("the panel loads lead-status.js before sidepanel.js, and the report read asks for the AI marker", () => {
  const html = readFileSync("tmp_extension/quo-crm-extension/sidepanel.html", "utf8");
  expect(html.indexOf('src="lead-status.js"')).toBeGreaterThan(-1);
  expect(html.indexOf('src="lead-status.js"')).toBeLessThan(html.indexOf('src="sidepanel.js"'));
  const background = readFileSync("tmp_extension/quo-crm-extension/background.js", "utf8");
  const report = background.slice(background.indexOf('.select("id, job_id, customer_name, customer_phone, created_at, status, status_source'), background.indexOf("dateTo: toDate.toISOString()"));
  expect(report).toContain("statusSource: lead.status_source ?? null");
});
