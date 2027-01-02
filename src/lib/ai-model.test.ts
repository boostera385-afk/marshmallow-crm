import { afterEach, describe, expect, it, vi } from "vitest";
import { aiModel, aiRequest } from "../../supabase/functions/_shared/ai-model";

afterEach(() => vi.unstubAllGlobals());

describe("AI model setting", () => {
  it("keeps the current model and settings until AI_MODEL is set", () => {
    expect(aiModel(() => undefined)).toBe("gpt-4o-mini");
    expect(aiModel(() => "  ")).toBe("gpt-4o-mini");
    expect(aiRequest(450)).toEqual({ model: "gpt-4o-mini", temperature: 0, max_tokens: 450 });
  });

  it("uses a changed secret on the next call, without a restart", () => {
    let secret = "";
    vi.stubGlobal("Deno", { env: { get: (key: string) => (key === "AI_MODEL" ? secret : undefined) } });
    expect(aiRequest(500).model).toBe("gpt-4o-mini");
    secret = "gpt-6-luna";
    expect(aiRequest(500)).toEqual({ model: "gpt-6-luna", reasoning_effort: "none", max_completion_tokens: 500 });
  });

  it("gives a short answer enough room on a newer model", () => {
    expect(aiRequest(20, "gpt-6-luna")).toEqual({ model: "gpt-6-luna", reasoning_effort: "none", max_completion_tokens: 200 });
  });
});
