import { createClient } from "@supabase/supabase-js";
import { createProcessorDailyHandler } from "../_shared/processor-board-handler.ts";
import { meteredFetch, usageRecorder } from "../_shared/openai-usage.ts";

Deno.serve(createProcessorDailyHandler({
  createClient,
  env: (name) => Deno.env.get(name),
  fetcher: meteredFetch("processor_board", usageRecorder(Deno.env.get("SUPABASE_URL"), Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))),
}));
