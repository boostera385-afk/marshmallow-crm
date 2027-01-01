// =============================================================================
// support-requests-cleanup — daily: deletes requests rejected more than
// 10 days ago, screenshots first. Open and Done requests are never touched.
// Caller: pg_cron (marshmallow_private.cron_support_requests_cleanup) with x-cron-secret.
// Body (optional): { keep_days?: 7-365 (10) }
// =============================================================================
import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse } from "../_shared/quo-ai.ts";
import { AUTO_DELETE_STATUSES, SCREENSHOT_BUCKET, runSupportRequestCleanup } from "../_shared/support-requests.ts";

function cronSecretFrom(value: unknown): string | null {
  if (Array.isArray(value)) return value.find((v): v is string => typeof v === "string" && v.trim().length > 0) ?? null;
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof (value as Record<string, unknown>).secret === "string") return String((value as Record<string, unknown>).secret);
  return null;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) return jsonResponse({ error: "Server is not configured." }, 500);
  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  const requestSecret = req.headers.get("x-cron-secret");
  if (!requestSecret) return jsonResponse({ error: "Not allowed." }, 401);
  const envSecret = Deno.env.get("FUNCTION_CRON_SECRET");
  let valid = !!envSecret && requestSecret === envSecret;
  if (!valid) {
    const { data: setting } = await admin.from("quo_ai_settings").select("value").eq("key", "cron_secret").maybeSingle();
    const stored = cronSecretFrom(setting?.value);
    valid = !!stored && requestSecret === stored;
  }
  if (!valid) return jsonResponse({ error: "Not allowed." }, 401);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* defaults */ }
  const keepDays = Number.isInteger(body.keep_days) ? Math.min(365, Math.max(7, Number(body.keep_days))) : 10;

  try {
    const result = await runSupportRequestCleanup({
      async listExpired(cutoffIso, limit) {
        const { data, error } = await admin
          .from("support_requests")
          .select("id, screenshot_paths")
          .in("status", [...AUTO_DELETE_STATUSES])
          .lt("resolved_at", cutoffIso)
          .order("resolved_at", { ascending: true })
          .limit(limit);
        if (error) throw new Error(`read failed: ${error.message}`);
        return data ?? [];
      },
      async removeFiles(paths) {
        const { error } = await admin.storage.from(SCREENSHOT_BUCKET).remove(paths);
        if (error) throw new Error(`screenshot removal failed: ${error.message}`);
      },
      async deleteRows(ids, cutoffIso) {
        const { count, error } = await admin
          .from("support_requests")
          .delete({ count: "exact" })
          .in("id", ids)
          .in("status", [...AUTO_DELETE_STATUSES])
          .lt("resolved_at", cutoffIso);
        if (error) throw new Error(`delete failed: ${error.message}`);
        return count ?? 0;
      },
    }, { keepDays, now: new Date() });
    return jsonResponse({ ok: result.stopped !== "files_failed", keep_days: keepDays, ...result }, result.stopped === "files_failed" ? 500 : 200);
  } catch (error) {
    return jsonResponse({ ok: false, error: error instanceof Error ? error.message : "clean-up failed" }, 500);
  }
});
