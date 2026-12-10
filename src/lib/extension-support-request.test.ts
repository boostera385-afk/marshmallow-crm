import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const root = "tmp_extension/quo-crm-extension";
const source = readFileSync(`${root}/support-request.js`, "utf8");
const sidepanel = readFileSync(`${root}/sidepanel.html`, "utf8");

/** The real side-panel markup for the header button and the request sheet. */
function markup() {
  const button = sidepanel.slice(sidepanel.indexOf('<button type="button" id="support-open"'), sidepanel.indexOf("</button>", sidepanel.indexOf('id="support-open"')) + 9);
  const start = sidepanel.indexOf('<div id="support-overlay"');
  const end = sidepanel.indexOf("<!-- Feedback Toast Notification Area -->");
  return `<div id="user-session-bar"></div>${button}${sidepanel.slice(start, end)}`;
}

afterEach(() => document.body.replaceChildren());

function start(reply: (message: { type: string; payload?: Record<string, unknown> }) => unknown, signedIn = true) {
  document.body.innerHTML = markup();
  const sendMessage = vi.fn(async (message) => {
    if (message.type === "CHECK_AUTH") return signedIn ? { success: true, role: "customer_service", fullName: "Synthetic CS" } : { success: false };
    return reply(message);
  });
  runInNewContext(source, { document, chrome: { runtime: { sendMessage } }, MutationObserver, FileReader, setTimeout, console });
  return sendMessage;
}

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

describe("Donut: report an issue / request a feature", () => {
  it("is offered only to signed-in users", async () => {
    start(() => ({}), false);
    await Promise.resolve();
    await waitFor(() => expect(el("support-open").hidden).toBe(true));
  });

  it("sends through the shared server function with the captured Quo tab, and shows the request number", async () => {
    const send = start((message) => {
      if (message.type === "CAPTURE_QUO_TAB") return { success: true, dataUrl: "data:image/jpeg;base64,AAAA" };
      if (message.type === "SUPPORT_REQUEST") return { success: true, ref: 21, slack: "sent", screenshotsFailed: 0 };
      return {};
    });
    await waitFor(() => expect(el("support-open").hidden).toBe(false));
    fireEvent.click(el("support-open"));
    expect(el("support-overlay").hidden).toBe(false);
    await waitFor(() => expect(el("support-sender").textContent).toBe("Sending as Synthetic CS · CS · from Donut"));

    expect(el<HTMLButtonElement>("support-send").disabled).toBe(true);
    fireEvent.click(el("support-capture"));
    await waitFor(() => expect(document.querySelectorAll(".support-thumb")).toHaveLength(1));
    const box = el<HTMLTextAreaElement>("support-message");
    fireEvent.input(box, { target: { value: "Lead capture froze on Save" } });
    fireEvent.click(el("support-urgent"));
    fireEvent.submit(el("support-form"));

    await waitFor(() => expect(el("support-status").textContent).toContain("Request #21 sent"));
    expect(send).toHaveBeenCalledWith({
      type: "SUPPORT_REQUEST",
      payload: { kind: "issue", message: "Lead capture froze on Save", urgent: true, screenshots: ["data:image/jpeg;base64,AAAA"] },
    });
    expect(box.value).toBe("");
    expect(document.querySelectorAll(".support-thumb")).toHaveLength(0);
  });

  it("never sends a feature request as urgent", async () => {
    const send = start(() => ({ success: true, ref: 22, slack: "sent", screenshotsFailed: 0 }));
    await waitFor(() => expect(el("support-open").hidden).toBe(false));
    fireEvent.click(el("support-open"));
    fireEvent.click(el("support-urgent"));
    fireEvent.click(document.querySelector('input[value="feature"]')!);
    expect(el("support-urgent-row").hidden).toBe(true);
    fireEvent.input(el("support-message"), { target: { value: "Show last message" } });
    fireEvent.submit(el("support-form"));
    await waitFor(() => expect(el("support-status").textContent).toContain("Request #22 sent"));
    expect(send.mock.calls.find(([m]) => m.type === "SUPPORT_REQUEST")?.[0].payload).toMatchObject({ kind: "feature", urgent: false });
  });

  it("keeps the typed message and shows the server's reason when the send fails", async () => {
    start(() => ({ success: false, error: "You've sent several requests in the last few minutes. Please wait a little and try again." }));
    await waitFor(() => expect(el("support-open").hidden).toBe(false));
    fireEvent.click(el("support-open"));
    fireEvent.input(el("support-message"), { target: { value: "Donut is slow" } });
    fireEvent.submit(el("support-form"));
    await waitFor(() => expect(el("support-status").textContent).toContain("several requests"));
    expect(el("support-status").className).toContain("is-error");
    expect(el<HTMLTextAreaElement>("support-message").value).toBe("Donut is slow");
  });
});
