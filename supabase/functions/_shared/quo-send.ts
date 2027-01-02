/**
 * Sends one text through Quo. Server side only: the key never leaves the Edge Function.
 *
 * Quo documents no duplicate protection, so the outcome says whether a second try is safe:
 * only an explicit refusal is. No answer, a 5xx or an unreadable success is "unknown".
 */
export type SendOutcome =
  | { outcome: "accepted"; id: string }
  | { outcome: "retry" | "failed" | "unknown"; note: string };

const SEND_TIMEOUT_MS = 10_000;

/** Plain words for staff; never Quo's raw answer, which can repeat the phone number. */
function refusal(status: number, body: unknown): string {
  const text = JSON.stringify(body ?? "").toLowerCase();
  if (/opted out/.test(text)) return "The technician opted out of texts from this Quo line.";
  if (/a2p|tfn|registration/.test(text)) return "Quo refused the text: US carrier registration is not complete.";
  if (status === 402) return "Quo refused the text: no prepaid credits or the subscription expired.";
  if (status === 401) return "Quo refused the text: the API key is not valid.";
  if (status === 403) return "Quo refused the text: this line may not send, or the daily carrier limit was reached.";
  if (status === 400) return "Quo refused the text: the technician's phone cannot receive texts.";
  return `Quo refused the text (HTTP ${status}).`;
}

export async function sendQuoText(
  message: { to: string; from: string; body: string },
  options: { apiKey: string; apiBase?: string; fetcher?: typeof fetch },
): Promise<SendOutcome> {
  if (!/^\+1\d{10}$/.test(message.to) || !/^PN/.test(message.from) || !message.body.trim() || message.body.length > 1600) {
    return { outcome: "failed", note: "The technician's phone, the Quo line or the message is not valid." };
  }
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(`${(options.apiBase || "https://api.quo.com/v1").replace(/\/$/, "")}/messages`, {
      method: "POST",
      headers: { Authorization: options.apiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ content: message.body, from: message.from, to: [message.to] }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    return { outcome: "unknown", note: "Quo did not answer. The text may have gone out; check the technician chat." };
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) {
    const id = (body as { data?: { id?: unknown } } | null)?.data?.id;
    return typeof id === "string" && id ? { outcome: "accepted", id }
      : { outcome: "unknown", note: "Quo's answer was not readable. The text may have gone out; check the technician chat." };
  }
  if (response.status === 429) return { outcome: "retry", note: "Quo is limiting texts right now." };
  if (response.status >= 500 || response.status === 408) return { outcome: "unknown", note: "Quo had an error. The text may have gone out; check the technician chat." };
  return { outcome: "failed", note: refusal(response.status, body) };
}
