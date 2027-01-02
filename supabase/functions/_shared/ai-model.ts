/**
 * The OpenAI model every live AI feature uses, with the request settings it needs.
 * To change it, set the Edge Function secret AI_MODEL; nothing has to be deployed.
 * Without the secret the current model stays. gpt-4o-mini stops on 14 January
 * 2027: see docs/OPENAI_MODEL_SWITCH.md. Copilot (paused) keeps its own pin.
 */
export const DEFAULT_AI_MODEL = "gpt-4o-mini";

type DenoEnv = { Deno?: { env: { get(key: string): string | undefined } } };
const readEnv = (key: string) => (globalThis as DenoEnv).Deno?.env.get(key);

/** Read on every call, so a changed secret needs no restart. */
export function aiModel(env: (key: string) => string | undefined = readEnv): string {
  return env("AI_MODEL")?.trim() || DEFAULT_AI_MODEL;
}

/**
 * Model and limits for one Chat Completions request. Newer models reason by
 * default and count that against the answer limit, so a short answer could be
 * cut off: reasoning is turned off, and the limit never goes below 200 tokens.
 */
export function aiRequest(maxTokens: number, model = aiModel()) {
  return model.startsWith("gpt-4")
    ? { model, temperature: 0, max_tokens: maxTokens }
    : { model, reasoning_effort: "none", max_completion_tokens: Math.max(200, maxTokens) };
}
