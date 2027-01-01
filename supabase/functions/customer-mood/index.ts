// =============================================================================
// customer-mood — reads how customers feel from their saved Quo texts.
// Caller: pg_cron only (marshmallow_private.cron_customer_mood) with x-cron-secret.
// The database hands out leads with a new customer text (claim_customer_mood_checks),
// at most 20 per run, and keeps manual moods safe (save_customer_mood).
// The response and logs hold counts only, never customer text.
// =============================================================================
import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse } from "../_shared/quo-ai.ts";
import { meteredFetch, usageRecorder } from "../_shared/openai-usage.ts";
import { runMoodChecks, type MoodCheck } from "../_shared/customer-mood.ts";

const MAX_PER_RUN = 20;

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
  if (!supabaseUrl || !serviceKey || !apiKey) return jsonResponse({ error: "Server is not configured." }, 500);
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

  try {
    const summary = await runMoodChecks({
      apiKey,
      fetchAi: meteredFetch("customer_mood", usageRecorder(supabaseUrl, serviceKey)),
      async claim() {
        const { data, error } = await admin.rpc("claim_customer_mood_checks", { p_limit: MAX_PER_RUN });
        if (error) throw new Error(`claim failed: ${error.code}`);
        return (data ?? []) as MoodCheck[];
      },
      async save(check, result) {
        const { data, error } = await admin.rpc("save_customer_mood", {
          p_lead_id: check.lead_id, p_claim: check.claim, p_read_through: check.read_through, p_mood: result.mood, p_quote: result.quote,
        });
        if (error) throw new Error(`save failed: ${error.code}`);
        return data === true;
      },
    });
    console.log("customer_mood", JSON.stringify(summary));
    return jsonResponse(summary);
  } catch (error) {
    console.error("customer_mood_run_failed", error instanceof Error ? error.message : "exception");
    return jsonResponse({ error: "Customer mood run failed." }, 500);
  }
});
