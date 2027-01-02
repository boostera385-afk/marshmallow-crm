// =============================================================================
// Report an issue / Request a feature (CRM header + Donut side panel).
//
// Actions (POST, signed-in user):
//   submit      any role   -> saves the request, uploads screenshots, alerts Slack
//   set_status  Admin only -> approve / in progress / done / reject, Slack update
//   resend      Admin only -> retries a Slack alert that failed
//   delete      Admin only -> permanently deletes Done / Rejected requests with
//               their screenshots, and records who did it in activity_logs
//
// The request is saved BEFORE Slack is called: a Slack outage never loses a
// request and never reports the save as failed. Who sent it comes from the
// verified account, not from the body. Screenshots stay in private Storage and
// are only linked ("open in CRM") from Slack, because CRM screens show customer
// details.
// =============================================================================

export type RequestKind = "issue" | "feature";
export type RequestStatus = "new" | "approved" | "in_progress" | "done" | "rejected";
export type RequestSource = "crm" | "donut";
export type SlackStatus = "pending" | "sent" | "failed" | "not_configured";

export const REQUEST_STATUSES: readonly RequestStatus[] = ["new", "approved", "in_progress", "done", "rejected"];
export const CLOSED_STATUSES: readonly RequestStatus[] = ["done", "rejected"];
/** Deleted by the daily clean-up. Done requests are history: only an Admin deletes them. */
export const AUTO_DELETE_STATUSES: readonly RequestStatus[] = ["rejected"];
export const MAX_DELETE = 100;
export const MAX_MESSAGE = 4000;
export const MIN_MESSAGE = 3;
export const MAX_SCREENSHOTS = 3;
export const MAX_SCREENSHOT_BYTES = 3 * 1024 * 1024;
export const MAX_REVIEW_NOTE = 1000;
export const RATE_LIMIT_COUNT = 5;
export const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
export const SCREENSHOT_BUCKET = "support-screenshots";

const IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const STATUS_LABEL: Record<RequestStatus, string> = {
  new: "New",
  approved: "Approved",
  in_progress: "In progress",
  done: "Done",
  rejected: "Rejected",
};

const ROLE_LABEL: Record<string, string> = {
  admin: "Admin",
  processor: "Processor",
  customer_service: "CS",
  cs_admin: "CS Admin",
  opr: "OPR",
  opr_admin: "OPR Admin",
};

export interface SupportRequest {
  id: string;
  ref: number;
  kind: RequestKind;
  message: string;
  is_urgent: boolean;
  status: RequestStatus;
  source: RequestSource;
  page_path: string | null;
  page_title: string | null;
  app_version: string | null;
  screenshot_paths: string[];
  created_by: string | null;
  reporter_name: string | null;
  reporter_email: string | null;
  reporter_role: string | null;
  slack_status: SlackStatus;
  reviewed_by_name?: string | null;
  review_note?: string | null;
  created_at: string;
}

export interface Reporter { name: string | null; email: string | null; role: string | null }

export interface NewReport {
  kind: RequestKind;
  message: string;
  is_urgent: boolean;
  source: RequestSource;
  page_path: string | null;
  page_title: string | null;
  app_version: string | null;
  user_agent: string | null;
  created_by: string;
  reporter_name: string | null;
  reporter_email: string | null;
  reporter_role: string | null;
}

export type ReportPatch = Partial<{
  status: RequestStatus;
  screenshot_paths: string[];
  slack_status: SlackStatus;
  slack_error: string | null;
  reviewed_by: string;
  reviewed_by_name: string | null;
  reviewed_at: string;
  resolved_at: string | null;
  review_note: string | null;
  updated_at: string;
}>;

export interface SlackResult { status: Exclude<SlackStatus, "pending">; error?: string }

export interface RequestDeps {
  authenticate(req: Request): Promise<{ userId: string }>;
  getReporter(userId: string): Promise<Reporter>;
  countRecent(userId: string, sinceIso: string): Promise<number>;
  insertReport(row: NewReport): Promise<SupportRequest>;
  getReport(id: string): Promise<SupportRequest | null>;
  updateReport(id: string, patch: ReportPatch): Promise<SupportRequest | null>;
  uploadScreenshot(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  postSlack(message: SlackMessage): Promise<SlackResult>;
  /** The Done / Rejected ones among these ids. */
  listClosed(ids: string[]): Promise<{ id: string; screenshot_paths: string[] }[]>;
  removeFiles(paths: string[]): Promise<void>;
  /** Deletes the ids that are still Done / Rejected; returns their numbers. */
  deleteClosed(ids: string[]): Promise<number[]>;
  logDeletion(entry: { userId: string; userName: string; refs: number[] }): Promise<void>;
  crmBaseUrl: string;
  now(): Date;
}

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Slack mrkdwn escaping: blocks <!channel>, <@user> and <url|fake> links. */
export function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function clip(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/** Keep only a page path: query strings and fragments can hold customer data. */
export function safePagePath(value: unknown): string | null {
  const raw = clip(value, 2000);
  if (!raw) return null;
  try {
    const url = new URL(raw, "https://crm.invalid");
    return url.pathname.slice(0, 300) || "/";
  } catch {
    return null;
  }
}

export function roleLabel(role: string | null | undefined): string {
  return role ? ROLE_LABEL[role] ?? role : "Unknown role";
}

/** A one-line summary from the first line of the message (no title field). */
export function summarize(message: string, max = 90): string {
  const firstLine = message.trim().split(/\r?\n/).find((line) => line.trim()) ?? "";
  const line = firstLine.trim().replace(/\s+/g, " ");
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

export interface SlackMessage { text: string; blocks: unknown[] }

export function reportLink(crmBaseUrl: string, id: string): string {
  return `${crmBaseUrl.replace(/\/$/, "")}/settings?tab=requests&report=${id}`;
}

export function buildSlackReport(report: SupportRequest, crmBaseUrl: string): SlackMessage {
  const isIssue = report.kind === "issue";
  const label = isIssue ? "Issue" : "Feature request";
  const icon = isIssue ? (report.is_urgent ? ":rotating_light:" : ":beetle:") : ":bulb:";
  const summary = escapeSlack(summarize(report.message));
  const who = `${escapeSlack(report.reporter_name || report.reporter_email || "Unknown user")} (${escapeSlack(roleLabel(report.reporter_role))})`;
  const where = report.source === "donut"
    ? "Donut extension"
    : `CRM${report.page_title ? ` · ${escapeSlack(report.page_title)}` : ""}${report.page_path ? ` (\`${escapeSlack(report.page_path)}\`)` : ""}`;
  const body = escapeSlack(report.message.length > 2800 ? `${report.message.slice(0, 2800)}…` : report.message);
  const shots = report.screenshot_paths.length;
  const link = reportLink(crmBaseUrl, report.id);
  const context = [
    `*From:* ${who}`,
    `*Where:* ${where}`,
    ...(report.app_version ? [`*Version:* ${escapeSlack(report.app_version)}`] : []),
    ...(shots ? [`:camera: ${shots} screenshot${shots === 1 ? "" : "s"} (in CRM)`] : []),
  ];
  return {
    text: `${isIssue && report.is_urgent ? "URGENT " : ""}${label} #${report.ref}: ${summary}`,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `${icon} *${isIssue && report.is_urgent ? "URGENT " : ""}${label} #${report.ref}*\n${body}`,
        },
      },
      { type: "context", elements: context.map((text) => ({ type: "mrkdwn", text })) },
      // A plain link: a Slack button would need an interactivity endpoint.
      { type: "section", text: { type: "mrkdwn", text: `:point_right: <${link}|Review and approve in Marshmallow>` } },
    ],
  };
}

export function buildSlackStatusUpdate(report: SupportRequest, reviewer: string, crmBaseUrl: string): SlackMessage {
  const icon: Record<RequestStatus, string> = {
    new: ":new:", approved: ":white_check_mark:", in_progress: ":hammer_and_wrench:", done: ":tada:", rejected: ":no_entry_sign:",
  };
  const label = report.kind === "issue" ? "Issue" : "Feature request";
  const text = `${icon[report.status]} ${label} #${report.ref} is now *${STATUS_LABEL[report.status]}* (by ${escapeSlack(reviewer)}): ${escapeSlack(summarize(report.message, 70))}`;
  const note = report.review_note?.trim();
  const noteLine = note
    ? `\n>*${report.status === "rejected" ? "Reason" : "Comment"}:* ${escapeSlack(note).replace(/\n/g, "\n>")}`
    : "";
  return {
    text: `${label} #${report.ref} is now ${STATUS_LABEL[report.status]}`,
    blocks: [{ type: "section", text: { type: "mrkdwn", text: `${text}  <${reportLink(crmBaseUrl, report.id)}|Open>${noteLine}` } }],
  };
}

interface DecodedImage { bytes: Uint8Array; contentType: string; ext: string }

/** Accepts `data:image/...;base64,...`. Returns null for anything else. */
export function decodeScreenshot(value: unknown): DecodedImage | null {
  if (typeof value !== "string") return null;
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(value);
  if (!match) return null;
  const contentType = match[1];
  // Reject before decoding anything too large.
  if (Math.floor(match[2].length * 3 / 4) > MAX_SCREENSHOT_BYTES + 3) return null;
  let binary: string;
  try { binary = atob(match[2]); } catch { return null; }
  if (binary.length > MAX_SCREENSHOT_BYTES || binary.length === 0) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return { bytes, contentType, ext: IMAGE_TYPES[contentType] };
}

// ---------------------------------------------------------------------------
// HTTP handler
// ---------------------------------------------------------------------------

export function createSupportRequestHandler(deps: RequestDeps) {
  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response(null, { headers });
    if (req.method !== "POST") return reply({ error: "Use POST" }, 405);
    let userId = "";
    try {
      ({ userId } = await deps.authenticate(req));
    } catch {
      userId = "";
    }
    if (!userId) return reply({ error: "Sign in to send a request." }, 401);

    let body: Record<string, unknown>;
    try {
      const raw = await req.text();
      if (raw.length > 14_000_000) return reply({ error: "Request too large. Use smaller screenshots." }, 413);
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return reply({ error: "Invalid request" }, 400);
      body = parsed as Record<string, unknown>;
    } catch {
      return reply({ error: "Invalid request" }, 400);
    }

    try {
      if (body.action === "submit") return await submit(deps, userId, body);
      if (body.action === "set_status" || body.action === "resend") return await review(deps, userId, body);
      if (body.action === "delete") return await removeRequests(deps, userId, body);
      return reply({ error: "Invalid action" }, 400);
    } catch (error) {
      console.error("support-requests failed:", error instanceof Error ? error.message : error);
      return reply({ error: "Requests are unavailable right now. Try again in a minute." }, 503);
    }
  };
}

async function submit(deps: RequestDeps, userId: string, body: Record<string, unknown>): Promise<Response> {
  const kind = body.kind === "issue" || body.kind === "feature" ? body.kind : null;
  if (!kind) return reply({ error: "Choose Issue or Feature." }, 400);
  const source = body.source === "donut" ? "donut" : body.source === "crm" ? "crm" : null;
  if (!source) return reply({ error: "Invalid request" }, 400);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (message.length < MIN_MESSAGE) return reply({ error: "Tell us a little more about it." }, 400);
  if (message.length > MAX_MESSAGE) return reply({ error: `Keep it under ${MAX_MESSAGE} characters.` }, 400);

  const rawShots = body.screenshots === undefined ? [] : body.screenshots;
  if (!Array.isArray(rawShots) || rawShots.length > MAX_SCREENSHOTS) return reply({ error: `Attach up to ${MAX_SCREENSHOTS} screenshots.` }, 400);
  const images: DecodedImage[] = [];
  for (const shot of rawShots) {
    const decoded = decodeScreenshot(shot);
    if (!decoded) return reply({ error: "A screenshot is not a supported image or is larger than 3 MB." }, 400);
    images.push(decoded);
  }

  const since = new Date(deps.now().getTime() - RATE_LIMIT_WINDOW_MS).toISOString();
  if ((await deps.countRecent(userId, since)) >= RATE_LIMIT_COUNT) {
    return reply({ error: "You've sent several requests in the last few minutes. Please wait a little and try again." }, 429);
  }

  const reporter = await deps.getReporter(userId);
  let report = await deps.insertReport({
    kind,
    message,
    is_urgent: kind === "issue" && body.urgent === true,
    source,
    page_path: source === "crm" ? safePagePath(body.pagePath) : null,
    page_title: clip(body.pageTitle, 120),
    app_version: clip(body.appVersion, 40),
    user_agent: clip(body.userAgent, 300),
    created_by: userId,
    reporter_name: reporter.name,
    reporter_email: reporter.email,
    reporter_role: reporter.role,
  });

  // The request is saved. Nothing below may turn this into a failed send.
  let screenshotsSaved = 0;
  let screenshotsFailed = 0;
  if (images.length) {
    const paths: string[] = [];
    for (const [index, image] of images.entries()) {
      const path = `${userId}/${report.id}/${index + 1}.${image.ext}`;
      try {
        await deps.uploadScreenshot(path, image.bytes, image.contentType);
        paths.push(path);
      } catch (error) {
        screenshotsFailed += 1;
        console.warn("request screenshot upload failed:", error instanceof Error ? error.message : error);
      }
    }
    if (paths.length) {
      try {
        report = (await deps.updateReport(report.id, { screenshot_paths: paths })) ?? { ...report, screenshot_paths: paths };
        screenshotsSaved = paths.length;
      } catch (error) {
        screenshotsFailed += paths.length;
        console.warn("request screenshot link failed:", error instanceof Error ? error.message : error);
      }
    }
  }

  const slack = await notifySlack(deps, report, buildSlackReport(report, deps.crmBaseUrl));
  return reply({ ok: true, id: report.id, ref: report.ref, slack, screenshotsSaved, screenshotsFailed });
}

async function notifySlack(deps: RequestDeps, report: SupportRequest, message: SlackMessage): Promise<SlackResult["status"]> {
  let result: SlackResult;
  try {
    result = await deps.postSlack(message);
  } catch (error) {
    result = { status: "failed", error: error instanceof Error ? error.message : "Slack request failed" };
  }
  try {
    await deps.updateReport(report.id, { slack_status: result.status, slack_error: result.error?.slice(0, 300) ?? null });
  } catch (error) {
    console.warn("request slack status not saved:", error instanceof Error ? error.message : error);
  }
  return result.status;
}

async function review(deps: RequestDeps, userId: string, body: Record<string, unknown>): Promise<Response> {
  const id = typeof body.id === "string" && UUID.test(body.id) ? body.id : null;
  if (!id) return reply({ error: "Invalid request" }, 400);
  const reviewer = await deps.getReporter(userId);
  if (reviewer.role !== "admin") return reply({ error: "Only an Admin can review requests." }, 403);
  const existing = await deps.getReport(id);
  if (!existing) return reply({ error: "This request no longer exists." }, 404);
  const reviewerName = reviewer.name || reviewer.email || "Admin";

  if (body.action === "resend") {
    const slack = await notifySlack(deps, existing, buildSlackReport(existing, deps.crmBaseUrl));
    return reply({ ok: true, slack });
  }

  const status = REQUEST_STATUSES.includes(body.status as RequestStatus) ? body.status as RequestStatus : null;
  if (!status) return reply({ error: "Choose a valid status." }, 400);
  if (body.note !== undefined && body.note !== null && typeof body.note !== "string") return reply({ error: "Invalid comment" }, 400);
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : null;
  if (note && note.length > MAX_REVIEW_NOTE) return reply({ error: `Keep the comment under ${MAX_REVIEW_NOTE} characters.` }, 400);
  if (status === "rejected" && (!note || note.length < 3)) return reply({ error: "Add a reason for rejecting, so the sender knows why." }, 400);
  if (status === existing.status && !note) return reply({ ok: true, report: existing, slack: "unchanged" });
  const nowIso = deps.now().toISOString();
  const updated = await deps.updateReport(id, {
    status,
    reviewed_by: userId,
    reviewed_by_name: reviewerName,
    reviewed_at: nowIso,
    resolved_at: CLOSED_STATUSES.includes(status) ? nowIso : null,
    review_note: note,
    updated_at: nowIso,
  });
  if (!updated) return reply({ error: "This request no longer exists." }, 404);
  // Saved. A Slack failure here is reported, not treated as a failed update.
  let slack: SlackResult["status"];
  try {
    slack = (await deps.postSlack(buildSlackStatusUpdate(updated, reviewerName, deps.crmBaseUrl))).status;
  } catch {
    slack = "failed";
  }
  return reply({ ok: true, report: updated, slack });
}

/**
 * Screenshots go first, as in the clean-up: if they cannot be removed the requests
 * stay, so no private screenshot is left behind without a request to find it by.
 */
async function removeRequests(deps: RequestDeps, userId: string, body: Record<string, unknown>): Promise<Response> {
  const raw = body.ids;
  if (!Array.isArray(raw) || !raw.length || !raw.every((id): id is string => typeof id === "string" && UUID.test(id))) {
    return reply({ error: "Choose the requests to delete." }, 400);
  }
  const ids = [...new Set(raw.map((id) => id.toLowerCase()))];
  if (ids.length > MAX_DELETE) return reply({ error: `Delete up to ${MAX_DELETE} requests at a time.` }, 400);
  const actor = await deps.getReporter(userId);
  if (actor.role !== "admin") return reply({ error: "Only an Admin can delete requests." }, 403);

  const rows = await deps.listClosed(ids);
  if (!rows.length) return reply({ ok: true, refs: [], skipped: ids.length, logged: true });
  const files = rows.flatMap((row) => row.screenshot_paths ?? []);
  if (files.length) {
    try {
      await deps.removeFiles(files);
    } catch (error) {
      console.error("request screenshots not removed:", error instanceof Error ? error.message : error);
      return reply({ error: "The screenshots couldn't be removed, so no requests were deleted. Try again." }, 502);
    }
  }
  const refs = (await deps.deleteClosed(rows.map((row) => row.id))).sort((a, b) => a - b);

  // Deleted. A log failure is reported, not treated as a failed delete.
  let logged = true;
  if (refs.length) {
    try {
      await deps.logDeletion({ userId, userName: actor.name || actor.email || "Admin", refs });
    } catch (error) {
      logged = false;
      console.error("request deletion not logged:", refs.join(","), error instanceof Error ? error.message : error);
    }
  }
  return reply({ ok: true, refs, skipped: ids.length - refs.length, logged });
}

// ---------------------------------------------------------------------------
// Slack incoming webhook
// ---------------------------------------------------------------------------

export async function postToSlackWebhook(
  webhookUrl: string | undefined,
  message: SlackMessage,
  fetchImpl: typeof fetch = fetch,
): Promise<SlackResult> {
  if (!webhookUrl) return { status: "not_configured" };
  if (!/^https:\/\/hooks\.slack\.com\//.test(webhookUrl)) return { status: "failed", error: "Slack webhook URL is invalid" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message),
      signal: controller.signal,
    });
    if (response.ok) return { status: "sent" };
    const detail = (await response.text().catch(() => "")).slice(0, 120);
    return { status: "failed", error: `Slack replied ${response.status}${detail ? `: ${detail}` : ""}` };
  } catch (error) {
    return { status: "failed", error: error instanceof Error ? error.message : "Slack request failed" };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 10-day clean-up of rejected requests
// ---------------------------------------------------------------------------

export interface CleanupDeps {
  listExpired(cutoffIso: string, limit: number): Promise<{ id: string; screenshot_paths: string[] }[]>;
  removeFiles(paths: string[]): Promise<void>;
  deleteRows(ids: string[], cutoffIso: string): Promise<number>;
}

export interface CleanupResult { deleted: number; filesRemoved: number; batches: number; stopped: "done" | "files_failed" | "limit" }

/**
 * Deletes requests rejected before the cutoff, screenshots first.
 * When a screenshot cannot be removed its rows are kept, so nothing is left
 * pointing at a missing file and the next run retries.
 */
export async function runSupportRequestCleanup(
  deps: CleanupDeps,
  options: { keepDays: number; now: Date; batchSize?: number; maxBatches?: number },
): Promise<CleanupResult> {
  const cutoffIso = new Date(options.now.getTime() - options.keepDays * 86_400_000).toISOString();
  const batchSize = options.batchSize ?? 200;
  const maxBatches = options.maxBatches ?? 10;
  const result: CleanupResult = { deleted: 0, filesRemoved: 0, batches: 0, stopped: "done" };
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const rows = await deps.listExpired(cutoffIso, batchSize);
    if (!rows.length) return result;
    result.batches += 1;
    const files = rows.flatMap((row) => row.screenshot_paths ?? []);
    if (files.length) {
      try {
        await deps.removeFiles(files);
        result.filesRemoved += files.length;
      } catch {
        result.stopped = "files_failed";
        return result;
      }
    }
    result.deleted += await deps.deleteRows(rows.map((row) => row.id), cutoffIso);
    if (rows.length < batchSize) return result;
  }
  result.stopped = "limit";
  return result;
}
