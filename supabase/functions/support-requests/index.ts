// =============================================================================
// support-requests — "Report an issue / Request a feature" from the CRM and Donut.
// Logic, validation and Slack formatting: ../_shared/support-requests.ts
//
// Secrets: SLACK_REQUESTS_WEBHOOK_URL (Slack incoming webhook; without it
//          requests are still saved and marked "not_configured"),
//          CRM_PUBLIC_URL (optional, default https://marshmallow.website).
// =============================================================================
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  CLOSED_STATUSES,
  SCREENSHOT_BUCKET,
  createSupportRequestHandler,
  postToSlackWebhook,
  type SupportRequest,
} from "../_shared/support-requests.ts";

const COLUMNS =
  "id, ref, kind, message, is_urgent, status, source, page_path, page_title, app_version, screenshot_paths, created_by, reporter_name, reporter_email, reporter_role, slack_status, reviewed_by_name, review_note, created_at";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const serviceKey = Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

Deno.serve(createSupportRequestHandler({
  async authenticate(req) {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token || !anonKey) return { userId: "" };
    const userClient = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await userClient.auth.getUser(token);
    return { userId: error ? "" : data.user?.id ?? "" };
  },
  async getReporter(userId) {
    const [profile, role] = await Promise.all([
      admin.from("profiles").select("full_name, email").eq("id", userId).maybeSingle(),
      admin.from("user_roles").select("role").eq("user_id", userId).maybeSingle(),
    ]);
    if (profile.error) throw new Error(profile.error.message);
    if (role.error) throw new Error(role.error.message);
    return { name: profile.data?.full_name ?? null, email: profile.data?.email ?? null, role: role.data?.role ?? null };
  },
  async countRecent(userId, sinceIso) {
    const { count, error } = await admin
      .from("support_requests")
      .select("id", { count: "exact", head: true })
      .eq("created_by", userId)
      .gte("created_at", sinceIso);
    if (error) throw new Error(error.message);
    return count ?? 0;
  },
  async insertReport(row) {
    const { data, error } = await admin.from("support_requests").insert(row).select(COLUMNS).single();
    if (error) throw new Error(error.message);
    return data as SupportRequest;
  },
  async getReport(id) {
    const { data, error } = await admin.from("support_requests").select(COLUMNS).eq("id", id).maybeSingle();
    if (error) throw new Error(error.message);
    return (data as SupportRequest | null) ?? null;
  },
  async updateReport(id, patch) {
    const { data, error } = await admin.from("support_requests").update(patch).eq("id", id).select(COLUMNS).maybeSingle();
    if (error) throw new Error(error.message);
    return (data as SupportRequest | null) ?? null;
  },
  async uploadScreenshot(path, bytes, contentType) {
    const { error } = await admin.storage.from(SCREENSHOT_BUCKET).upload(path, bytes, { contentType, upsert: false });
    if (error) throw new Error(error.message);
  },
  async listClosed(ids) {
    const { data, error } = await admin.from("support_requests").select("id, screenshot_paths").in("id", ids).in("status", [...CLOSED_STATUSES]);
    if (error) throw new Error(error.message);
    return data ?? [];
  },
  async removeFiles(paths) {
    const { error } = await admin.storage.from(SCREENSHOT_BUCKET).remove(paths);
    if (error) throw new Error(error.message);
  },
  async deleteClosed(ids) {
    const { data, error } = await admin.from("support_requests").delete().in("id", ids).in("status", [...CLOSED_STATUSES]).select("ref");
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => Number(row.ref));
  },
  async logDeletion({ userId, userName, refs }) {
    const numbers = refs.map((ref) => `#${ref}`).join(", ");
    const { error } = await admin.from("activity_logs").insert({
      user_id: userId,
      user_name: userName,
      action: "support_requests_deleted",
      target_type: "support_request",
      target_id: numbers,
      details: JSON.stringify({ refs, message: `Deleted ${refs.length === 1 ? "request" : "requests"} ${numbers} from Issues & Requests.` }),
    });
    if (error) throw new Error(error.message);
  },
  postSlack: (message) => postToSlackWebhook(Deno.env.get("SLACK_REQUESTS_WEBHOOK_URL"), message),
  crmBaseUrl: Deno.env.get("CRM_PUBLIC_URL") || "https://marshmallow.website",
  now: () => new Date(),
}));
