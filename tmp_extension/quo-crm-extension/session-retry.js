// Calls an Edge Function once more after renewing the sign-in when the server
// says the session is not valid (HTTP 401). A tab can hold an access token whose
// session the server already ended; renewing either recovers it or confirms the
// sign-in really expired. Mirrors src/lib/support-requests.ts in the CRM.
// A 401 is answered before anything is saved, so the retry cannot duplicate work.

const SESSION_EXPIRED_MESSAGE = "Your sign-in has expired. Sign in again, then send it.";
const CONNECTION_MESSAGE = "Couldn't reach Marshmallow. Check your connection and try again.";

function responseStatus(error) {
  const status = error && error.context && error.context.status;
  return typeof status === "number" ? status : null;
}

async function invokeWithSessionRetry(client, name, body) {
  let result = await client.functions.invoke(name, { body });
  if (!result.error || responseStatus(result.error) !== 401) return result;

  const refreshed = await client.auth.refreshSession();
  if (refreshed.error && refreshed.error.name === "AuthRetryableFetchError") throw new Error(CONNECTION_MESSAGE);
  if (refreshed.error || !refreshed.data || !refreshed.data.session) throw new Error(SESSION_EXPIRED_MESSAGE);

  result = await client.functions.invoke(name, { body });
  if (result.error && responseStatus(result.error) === 401) throw new Error(SESSION_EXPIRED_MESSAGE);
  return result;
}
