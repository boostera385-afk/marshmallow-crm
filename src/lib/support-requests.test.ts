import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ invoke: vi.fn(), refreshSession: vi.fn() }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: state.invoke }, auth: { refreshSession: state.refreshSession } },
}));

import { SESSION_EXPIRED_MESSAGE, setSupportRequestStatus, submitSupportRequest } from "./support-requests";

/** The shape supabase-js gives a non-2xx Edge Function reply. */
function httpError(status: number, error: string) {
  return { data: null, error: { name: "FunctionsHttpError", context: new Response(JSON.stringify({ error }), { status }) } };
}
const saved = { data: { ok: true, id: "r1", ref: 12, slack: "sent", screenshotsSaved: 0, screenshotsFailed: 0 }, error: null };
const input = { kind: "issue" as const, message: "Saving the schedule fails", urgent: false, pagePath: "/leads", screenshots: [] };

beforeEach(() => {
  state.invoke.mockReset();
  state.refreshSession.mockReset();
});

describe("support requests when the session was ended on the server", () => {
  it("renews the sign-in and sends the request once more", async () => {
    state.invoke.mockResolvedValueOnce(httpError(401, "Sign in to send a request.")).mockResolvedValueOnce(saved);
    state.refreshSession.mockResolvedValue({ data: { session: { access_token: "new" } }, error: null });

    await expect(submitSupportRequest(input)).resolves.toMatchObject({ ref: 12 });
    expect(state.refreshSession).toHaveBeenCalledTimes(1);
    expect(state.invoke).toHaveBeenCalledTimes(2);
    expect(state.invoke.mock.calls[1][1].body).toEqual(state.invoke.mock.calls[0][1].body);
  });

  it("says the sign-in expired and does not resend when renewal fails", async () => {
    state.invoke.mockResolvedValue(httpError(401, "Sign in to send a request."));
    state.refreshSession.mockResolvedValue({ data: { session: null }, error: { name: "AuthApiError", message: "Invalid Refresh Token" } });

    await expect(submitSupportRequest(input)).rejects.toThrow(SESSION_EXPIRED_MESSAGE);
    expect(state.invoke).toHaveBeenCalledTimes(1);
  });

  it("says the sign-in expired when the renewed session is still refused", async () => {
    state.invoke.mockResolvedValue(httpError(401, "Sign in to send a request."));
    state.refreshSession.mockResolvedValue({ data: { session: { access_token: "new" } }, error: null });

    await expect(submitSupportRequest(input)).rejects.toThrow(SESSION_EXPIRED_MESSAGE);
    expect(state.invoke).toHaveBeenCalledTimes(2);
  });

  it("reports a connection problem, not an expired sign-in, when renewal can't reach the server", async () => {
    state.invoke.mockResolvedValue(httpError(401, "Sign in to send a request."));
    state.refreshSession.mockResolvedValue({ data: { session: null }, error: { name: "AuthRetryableFetchError", message: "Failed to fetch" } });

    await expect(submitSupportRequest(input)).rejects.toThrow("Couldn't reach Marshmallow");
    expect(state.invoke).toHaveBeenCalledTimes(1);
  });

  it("does not renew or resend for other refusals", async () => {
    state.invoke.mockResolvedValue(httpError(403, "Only an Admin can review requests."));

    await expect(setSupportRequestStatus("r1", "approved")).rejects.toThrow("Only an Admin can review requests.");
    expect(state.refreshSession).not.toHaveBeenCalled();
    expect(state.invoke).toHaveBeenCalledTimes(1);
  });
});
