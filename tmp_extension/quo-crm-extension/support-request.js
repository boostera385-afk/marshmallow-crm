// Report an issue / Request a feature from Donut. Uses the same
// `support-requests` server function as the CRM (through background.js); who
// sent it is read from the signed-in account on the server.
(function initializeSupportRequest() {
  const open = document.getElementById("support-open");
  const overlay = document.getElementById("support-overlay");
  const close = document.getElementById("support-close");
  const form = document.getElementById("support-form");
  const message = document.getElementById("support-message");
  const messageLabel = document.getElementById("support-message-label");
  const urgent = document.getElementById("support-urgent");
  const urgentRow = document.getElementById("support-urgent-row");
  const thumbs = document.getElementById("support-thumbs");
  const capture = document.getElementById("support-capture");
  const addImage = document.getElementById("support-add-image");
  const fileInput = document.getElementById("support-file");
  const hint = document.getElementById("support-shot-hint");
  const sender = document.getElementById("support-sender");
  const status = document.getElementById("support-status");
  const send = document.getElementById("support-send");
  const shotsBox = thumbs?.parentElement;
  if (!open || !overlay || !form) return;

  const MAX_SHOTS = 3;
  const ROLE = { admin: "Admin", processor: "Processor", customer_service: "CS", cs_admin: "CS Admin", opr: "OPR", opr_admin: "OPR Admin" };
  const PLACEHOLDER = {
    issue: "What went wrong? Which customer chat or step, and what you expected.",
    feature: "What would make your work faster?",
  };
  let shots = [];
  let busy = false;

  const kind = () => form.querySelector('input[name="support-kind"]:checked')?.value === "feature" ? "feature" : "issue";
  const setStatus = (text, tone) => {
    status.textContent = text;
    status.className = `support-status${tone ? ` is-${tone}` : ""}`;
  };
  const refreshSend = () => { send.disabled = busy || message.value.trim().length < 3; };

  const renderShots = () => {
    thumbs.replaceChildren();
    shots.forEach((shot, index) => {
      const item = document.createElement("div");
      item.className = "support-thumb";
      const img = document.createElement("img");
      img.src = shot;
      img.alt = `Screenshot ${index + 1}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Remove screenshot ${index + 1}`);
      remove.addEventListener("click", () => { shots = shots.filter((_, i) => i !== index); renderShots(); });
      item.append(img, remove);
      thumbs.append(item);
    });
    const full = shots.length >= MAX_SHOTS;
    capture.hidden = full;
    addImage.hidden = full;
    hint.textContent = full
      ? `${MAX_SHOTS} screenshots attached (the maximum).`
      : "Screenshots help us fix it faster. You can also paste one. Only Admin can see them.";
  };

  const readImage = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

  // Shrinks large images so the upload stays small (falls back to the original).
  const shrink = async (file) => {
    if (typeof createImageBitmap !== "function") return readImage(file);
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / bitmap.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
      return canvas.toDataURL("image/jpeg", 0.82);
    } catch {
      return readImage(file);
    }
  };

  const addFiles = async (files) => {
    const images = Array.from(files || []).filter((file) => /^image\/(png|jpeg|webp)$/.test(file.type));
    for (const file of images.slice(0, MAX_SHOTS - shots.length)) {
      try { shots.push(await shrink(file)); } catch { setStatus("That image couldn't be read. Try a PNG or JPG.", "error"); }
    }
    renderShots();
  };

  const reset = () => {
    form.reset();
    shots = [];
    renderShots();
    setStatus("", "");
    applyKind();
    refreshSend();
  };

  const applyKind = () => {
    const value = kind();
    messageLabel.textContent = value === "issue" ? "What's happening?" : "What do you need?";
    message.placeholder = PLACEHOLDER[value];
    urgentRow.hidden = value !== "issue";
    if (value !== "issue") urgent.checked = false;
  };

  const show = async () => {
    overlay.hidden = false;
    applyKind();
    refreshSend();
    message.focus();
    try {
      const auth = await chrome.runtime.sendMessage({ type: "CHECK_AUTH" });
      const name = auth?.fullName || auth?.user?.email || "you";
      sender.textContent = `Sending as ${name}${auth?.role && ROLE[auth.role] ? ` · ${ROLE[auth.role]}` : ""} · from Donut`;
    } catch {
      sender.textContent = "";
    }
  };
  const hide = () => { if (!busy) overlay.hidden = true; };

  const refreshAccess = async () => {
    try {
      const auth = await chrome.runtime.sendMessage({ type: "CHECK_AUTH" });
      open.hidden = !auth?.success;
    } catch {
      open.hidden = true;
    }
  };

  open.addEventListener("click", () => { void show(); });
  close.addEventListener("click", hide);
  overlay.addEventListener("click", (event) => { if (event.target === overlay) hide(); });
  overlay.addEventListener("keydown", (event) => { if (event.key === "Escape") hide(); });
  form.querySelectorAll('input[name="support-kind"]').forEach((input) => input.addEventListener("change", applyKind));
  message.addEventListener("input", refreshSend);
  message.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !send.disabled) form.requestSubmit();
  });
  addImage.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => { void addFiles(fileInput.files); fileInput.value = ""; });
  overlay.addEventListener("paste", (event) => {
    const files = Array.from(event.clipboardData?.files || []);
    if (files.some((file) => file.type.startsWith("image/"))) { event.preventDefault(); void addFiles(files); }
  });
  shotsBox?.addEventListener("dragover", (event) => { event.preventDefault(); shotsBox.classList.add("is-dragging"); });
  shotsBox?.addEventListener("dragleave", () => shotsBox.classList.remove("is-dragging"));
  shotsBox?.addEventListener("drop", (event) => { event.preventDefault(); shotsBox.classList.remove("is-dragging"); void addFiles(event.dataTransfer?.files); });

  capture.addEventListener("click", async () => {
    if (shots.length >= MAX_SHOTS) return;
    capture.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({ type: "CAPTURE_QUO_TAB" });
      if (!response?.success || !response.dataUrl) throw new Error(response?.error || "Couldn't capture the tab.");
      shots.push(response.dataUrl);
      renderShots();
      setStatus("", "");
    } catch (error) {
      setStatus(error?.message || "Couldn't capture the tab. Paste or add a screenshot instead.", "error");
    } finally {
      capture.disabled = false;
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || message.value.trim().length < 3) return;
    busy = true;
    refreshSend();
    send.textContent = "Sending…";
    setStatus("", "");
    try {
      const response = await chrome.runtime.sendMessage({
        type: "SUPPORT_REQUEST",
        payload: { kind: kind(), message: message.value.trim(), urgent: kind() === "issue" && urgent.checked, screenshots: shots },
      });
      if (!response?.success) throw new Error(response?.error || "Request not sent. Try again.");
      const notes = [response.slack === "sent" ? "The team has been alerted." : "It's saved. The team will see it in Marshmallow."];
      if (response.screenshotsFailed > 0) notes.push(`${response.screenshotsFailed} screenshot(s) couldn't be attached.`);
      form.reset();
      shots = [];
      renderShots();
      applyKind();
      setStatus(`Request #${response.ref} sent. ${notes.join(" ")}`, "success");
    } catch (error) {
      // Keep what the user typed so they can retry.
      setStatus(error?.message || "Request not sent. Try again.", "error");
    } finally {
      busy = false;
      send.textContent = "Send";
      refreshSend();
    }
  });

  renderShots();
  void refreshAccess();
  // Follow sign-in / sign-out: the side panel shows the session bar only when signed in.
  const sessionBar = document.getElementById("user-session-bar");
  if (sessionBar && typeof MutationObserver === "function") {
    new MutationObserver(() => {
      if (sessionBar.hidden) { overlay.hidden = true; open.hidden = true; reset(); } else void refreshAccess();
    }).observe(sessionBar, { attributes: true, attributeFilter: ["hidden"] });
  }
})();
