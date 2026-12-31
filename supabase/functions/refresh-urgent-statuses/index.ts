import { createClient } from "npm:@supabase/supabase-js@2";
import { createUrgentStatusHandler } from "../_shared/urgent-status-handler.ts";
import { meteredFetch, usageRecorder } from "../_shared/openai-usage.ts";

Deno.serve(createUrgentStatusHandler({
  createClient,
  env: (name) => Deno.env.get(name),
  aiFetch: meteredFetch("urgent_status", usageRecorder(Deno.env.get("SUPABASE_URL"), Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))),
}));
