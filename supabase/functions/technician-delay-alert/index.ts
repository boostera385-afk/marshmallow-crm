// =============================================================================
// technician-delay-alert — a waiting customer's text alerts the assigned technician.
// Caller: the database only (marshmallow_private.delay_alert_dispatch), with x-cron-secret:
// at once for a new customer text, and from a 20 second safety sweep.
// The database picks the chats, decides on every alert and writes the message; this
// function asks AI what the customer means and hands approved texts to Quo.
// The response and logs hold counts only, never customer text or phone numbers.
// =============================================================================
import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse } from "../_shared/quo-ai.ts";
import { meteredFetch, usageRecorder } from "../_shared/openai-usage.ts";
import { sendQuoText } from "../_shared/quo-send.ts";
import { runDelayAlerts, type DelayCheck, type DelaySend } from "../_shared/technician-delay.ts";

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
  const apiKey = Deno.env.get("OPENAI_API_KEY") ?? "";
  const quoKey = Deno.env.get("QUO_API_KEY") ?? "";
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

  const rpc = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await admin.rpc(name, args);
    if (error) throw new Error(`${name} failed: ${error.code}`);
    return data as T;
  };
  try {
    const summary = await runDelayAlerts({
      apiKey,
      fetchAi: meteredFetch("technician_delay", usageRecorder(supabaseUrl, serviceKey)),
      claimChecks: async () => (await rpc<DelayCheck[] | null>("claim_technician_delay_checks", { p_limit: 5 })) ?? [],
      finishCheck: (check, answer) => rpc<string>("finish_technician_delay_check", {
        p_lead_id: check.lead_id, p_claim: check.claim, p_message_at: check.message_at,
        p_decision: answer?.decision ?? null, p_message_id: answer?.messageId ?? null,
      }),
      claimSends: async () => (await rpc<DelaySend[] | null>("claim_technician_delay_sends", { p_limit: 5 })) ?? [],
      send: (message) => quoKey
        ? sendQuoText(message, { apiKey: quoKey, apiBase: Deno.env.get("QUO_API_BASE_URL") })
        : Promise.resolve({ outcome: "failed" as const, note: "QUO_API_KEY is not configured on the server." }),
      recordSend: (message, result) => rpc<string>("record_technician_delay_send", {
        p_alert_id: message.alert_id, p_outcome: result.outcome,
        p_quo_message_id: result.outcome === "accepted" ? result.id : null,
        p_note: result.outcome === "accepted" ? null : result.note,
      }),
    });
    console.log("technician_delay", JSON.stringify(summary));
    return jsonResponse(summary);
  } catch (error) {
    console.error("technician_delay_run_failed", error instanceof Error ? error.message : "exception");
    return jsonResponse({ error: "Technician delay run failed." }, 500);
  }
});
