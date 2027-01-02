import { supabase } from "@/integrations/supabase/client";

/**
 * "Report an issue / Request a feature" client helpers. Every action goes
 * through the `support-requests` Edge Function (supabase/functions/_shared/support-requests.ts),
 * which also serves Donut. The table is read directly (RLS: own rows, Admin all).
 */

export type RequestKind = "issue" | "feature";
export type RequestStatus = "new" | "approved" | "in_progress" | "done" | "rejected";
export type SlackDelivery = "pending" | "sent" | "failed" | "not_configured";

export const REQUEST_MAX_MESSAGE = 4000;
export const REQUEST_MAX_SCREENSHOTS = 3;
export const REQUEST_RETENTION_DAYS = 10;
export const REQUEST_BUCKET = "support-screenshots";
export const REQUEST_QUERY_KEY = ["support-requests"] as const;

export const REQUEST_STATUS_LABEL: Record<RequestStatus, string> = {
  new: "New",
  approved: "Approved",
  in_progress: "In progress",
  done: "Done",
  rejected: "Rejected",
};

export const OPEN_REQUEST_STATUSES: RequestStatus[] = ["new", "approved", "in_progress"];

export type RequestView = "open" | "done" | "rejected" | "all";

/** Statuses shown by an Admin list view; null means every status. */
export function statusesForView(view: RequestView): RequestStatus[] | null {
  if (view === "open") return OPEN_REQUEST_STATUSES;
  if (view === "all") return null;
  return [view];
}

export interface SupportRequestRow {
  id: string;
  ref: number;
  kind: RequestKind;
  message: string;
  is_urgent: boolean;
  status: RequestStatus;
  source: "crm" | "donut";
  page_path: string | null;
  page_title: string | null;
  app_version: string | null;
  screenshot_paths: string[];
  reporter_name: string | null;
  reporter_email: string | null;
  reporter_role: string | null;
  slack_status: SlackDelivery;
  reviewed_by_name: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  resolved_at: string | null;
  created_at: string;
}

export const REQUEST_COLUMNS =
  "id, ref, kind, message, is_urgent, status, source, page_path, page_title, app_version, screenshot_paths, reporter_name, reporter_email, reporter_role, slack_status, reviewed_by_name, review_note, reviewed_at, resolved_at, created_at";

export interface SubmitRequestInput {
  kind: RequestKind;
  message: string;
  urgent: boolean;
  pagePath: string;
  pageTitle?: string;
  screenshots: string[];
}

export interface SubmitRequestResult {
  ok: true;
  id: string;
  ref: number;
  slack: Exclude<SlackDelivery, "pending">;
  screenshotsSaved: number;
  screenshotsFailed: number;
}

export const SESSION_EXPIRED_MESSAGE = "Your sign-in has expired. Sign in again, then send it.";
const CONNECTION_MESSAGE = "Couldn't reach Marshmallow. Check your connection and try again.";

function responseStatus(error: unknown): number | null {
  const status = (error as { context?: { status?: unknown } } | null)?.context?.status;
  return typeof status === "number" ? status : null;
}

/**
 * A tab can keep an access token whose session the server already ended (for
 * example after a sign-out on another device). The function answers 401 before
 * saving anything, so renew the sign-in and retry once; if renewal fails, the
 * sign-in really expired. Donut does the same (tmp_extension/.../session-retry.js).
 */
async function invokeWithSessionRetry(body: Record<string, unknown>) {
  let result = await supabase.functions.invoke("support-requests", { body });
  if (!result.error || responseStatus(result.error) !== 401) return result;

  const refreshed = await supabase.auth.refreshSession();
  if (refreshed.error?.name === "AuthRetryableFetchError") throw new Error(CONNECTION_MESSAGE);
  if (refreshed.error || !refreshed.data.session) throw new Error(SESSION_EXPIRED_MESSAGE);

  result = await supabase.functions.invoke("support-requests", { body });
  if (result.error && responseStatus(result.error) === 401) throw new Error(SESSION_EXPIRED_MESSAGE);
  return result;
}

async function callSupportRequests<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await invokeWithSessionRetry(body);
  if (error) {
    let message: string | null = null;
    const ctx = (error as unknown as { context?: Response }).context;
    if (ctx && typeof ctx.json === "function") {
      try {
        const parsed = await ctx.clone().json();
        message = typeof parsed?.error === "string" ? parsed.error : null;
      } catch {
        message = null;
      }
    }
    throw new Error(message || CONNECTION_MESSAGE);
  }
  if (data && typeof data === "object" && "error" in data && typeof data.error === "string") throw new Error(data.error);
  return data as T;
}

export function submitSupportRequest(input: SubmitRequestInput): Promise<SubmitRequestResult> {
  return callSupportRequests<SubmitRequestResult>({
    action: "submit",
    source: "crm",
    kind: input.kind,
    message: input.message.trim(),
    urgent: input.kind === "issue" && input.urgent,
    pagePath: input.pagePath,
    pageTitle: input.pageTitle,
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
    screenshots: input.screenshots,
  });
}

export const REQUEST_MAX_NOTE = 1000;

/** Rejecting needs a reason; other status changes take an optional comment. */
export function noteIsRequired(status: RequestStatus): boolean {
  return status === "rejected";
}

export function setSupportRequestStatus(id: string, status: RequestStatus, note?: string) {
  const trimmed = note?.trim();
  return callSupportRequests<{ ok: true; slack: string; report: SupportRequestRow }>({
    action: "set_status",
    id,
    status,
    ...(trimmed ? { note: trimmed } : {}),
  });
}

export function resendSupportRequestToSlack(id: string) {
  return callSupportRequests<{ ok: true; slack: SlackDelivery }>({ action: "resend", id });
}

/** Only closed requests can be deleted, so active work is never removed by mistake. */
export const isRequestClosed = (status: RequestStatus) => status === "done" || status === "rejected";

const DELETE_BATCH = 100;

export interface DeleteRequestsResult {
  refs: number[];
  /** Reopened or already deleted by someone else. */
  skipped: number;
  logged: boolean;
  /** Set when a later batch failed: `refs` are gone, the rest are still there. */
  error?: string;
}

/** Permanently deletes closed requests and their screenshots (Admin; checked on the server). */
export async function deleteSupportRequests(ids: string[]): Promise<DeleteRequestsResult> {
  const total: DeleteRequestsResult = { refs: [], skipped: 0, logged: true };
  for (let start = 0; start < ids.length; start += DELETE_BATCH) {
    try {
      const batch = await callSupportRequests<DeleteRequestsResult>({ action: "delete", ids: ids.slice(start, start + DELETE_BATCH) });
      total.refs.push(...batch.refs);
      total.skipped += batch.skipped;
      total.logged &&= batch.logged;
    } catch (error) {
      if (!total.refs.length) throw error;
      total.error = error instanceof Error ? error.message : CONNECTION_MESSAGE;
      return total;
    }
  }
  return total;
}

/** What to tell the sender after a saved request. Never says "failed" for a saved one. */
export function describeSubmitOutcome(result: SubmitRequestResult): { title: string; detail: string } {
  const title = `Request #${result.ref} sent`;
  const notes: string[] = [];
  if (result.slack === "sent") notes.push("The team has been alerted on Slack.");
  else notes.push("It's saved. The team will see it in Marshmallow (the Slack alert is delayed).");
  if (result.screenshotsFailed > 0) {
    notes.push(`${result.screenshotsFailed} screenshot${result.screenshotsFailed === 1 ? "" : "s"} couldn't be attached.`);
  }
  return { title, detail: notes.join(" ") };
}

/** Shrinks an image to a JPEG data URL (≤1600px wide) so uploads stay small. */
export async function imageToDataUrl(blob: Blob, maxWidth = 1600, quality = 0.82): Promise<string> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, maxWidth / bitmap.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is not available");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", quality);
  } finally {
    bitmap.close();
  }
}

export function canCaptureScreen(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";
}

/**
 * Takes one frame of the screen the user picks (the browser asks first; the
 * current tab is offered by default). The caller hides its own dialog first.
 */
export async function captureScreenFrame(): Promise<string> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: "browser" },
    audio: false,
    // Chrome: offer "this tab" first.
    preferCurrentTab: true,
  } as DisplayMediaStreamOptions);
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    // Let the page repaint without the dialog before grabbing the frame.
    await new Promise((resolve) => setTimeout(resolve, 350));
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Couldn't capture the screen.");
    return await imageToDataUrl(blob);
  } finally {
    stream.getTracks().forEach((track) => track.stop());
  }
}

export function roleDisplayName(role: string | null | undefined): string {
  const labels: Record<string, string> = {
    admin: "Admin",
    processor: "Processor",
    customer_service: "CS",
    cs_admin: "CS Admin",
    opr: "OPR",
    opr_admin: "OPR Admin",
  };
  return role ? labels[role] ?? role : "";
}
