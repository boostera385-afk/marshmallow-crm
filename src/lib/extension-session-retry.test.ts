import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const root = "tmp_extension/quo-crm-extension";
const source = readFileSync(`${root}/session-retry.js`, "utf8");
const background = readFileSync(`${root}/background.js`, "utf8");

type Reply = { data: unknown; error: unknown };
type Retry = (client: unknown, name: string, body: unknown) => Promise<Reply>;

/** Loads Donut's real session-retry.js the way the service worker does. */
function load(): Retry {
  const sandbox: Record<string, unknown> = {};
  runInNewContext(`${source}\nthis.invokeWithSessionRetry = invokeWithSessionRetry;`, sandbox);
  return sandbox.invokeWithSessionRetry as Retry;
}

function client(replies: Reply[], refresh: Reply) {
  const invoke = vi.fn(async () => replies.shift() ?? replies[0]);
  const refreshSession = vi.fn(async () => refresh);
  return { invoke, refreshSession, client: { functions: { invoke }, auth: { refreshSession } } };
}
const unauthorized = { data: null, error: { context: { status: 401 } } };
const saved = { data: { ok: true, ref: 5 }, error: null };
const body = { action: "submit", source: "donut", kind: "issue", message: "Quo panel is blank" };

describe("Donut support request after the session was ended on the server", () => {
  it("renews the sign-in and sends once more", async () => {
    const c = client([unauthorized, saved], { data: { session: { access_token: "new" } }, error: null });
    await expect(load()(c.client, "support-requests", body)).resolves.toEqual(saved);
    expect(c.refreshSession).toHaveBeenCalledTimes(1);
    expect(c.invoke).toHaveBeenCalledTimes(2);
    expect(c.invoke).toHaveBeenLastCalledWith("support-requests", { body });
  });

  it("says the sign-in expired when renewal fails, without resending", async () => {
    const c = client([unauthorized], { data: { session: null }, error: { name: "AuthApiError" } });
    await expect(load()(c.client, "support-requests", body)).rejects.toThrow("Your sign-in has expired");
    expect(c.invoke).toHaveBeenCalledTimes(1);
  });

  it("reports a connection problem when renewal can't reach the server", async () => {
    const c = client([unauthorized], { data: { session: null }, error: { name: "AuthRetryableFetchError" } });
    await expect(load()(c.client, "support-requests", body)).rejects.toThrow("Couldn't reach Marshmallow");
  });

  it("passes other replies through untouched", async () => {
    const forbidden = { data: null, error: { context: { status: 429 } } };
    const c = client([forbidden], { data: { session: null }, error: null });
    await expect(load()(c.client, "support-requests", body)).resolves.toBe(forbidden);
    expect(c.refreshSession).not.toHaveBeenCalled();
  });

  it("is loaded by the service worker, used for requests, and Log out stays on this browser", () => {
    expect(background).toMatch(/importScripts\([^)]*"session-retry\.js"/);
    expect(background).toContain('invokeWithSessionRetry(supabaseClient, "support-requests", body)');
    expect(background).toContain('supabaseClient.auth.signOut({ scope: "local" })');
  });
});
