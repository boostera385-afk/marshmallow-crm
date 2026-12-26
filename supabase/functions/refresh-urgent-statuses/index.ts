import { createClient } from "npm:@supabase/supabase-js@2";
import { createUrgentStatusHandler } from "../_shared/urgent-status-handler.ts";

Deno.serve(createUrgentStatusHandler({ createClient, env: (name) => Deno.env.get(name) }));
