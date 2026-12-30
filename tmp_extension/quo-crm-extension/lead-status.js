// Shared by the native panel; mirrors src/lib/constants.ts STATUS_LABELS and
// src/lib/ai-status.ts (the AI tag's short reason). No network work.
// Donut shows the short reason only: the AI's chat quotes are Admin/Processor-only
// and are read in the CRM.
globalThis.DonutLeadStatus = (() => {
  const LABELS = {
    waiting_complete_details: "Waiting Complete Details",
    urgent_job: "Urgent Job",
    quote_sent_waiting: "Quote Sent - Waiting",
    post_visit_quote_sent_waiting: "Post Visit-Quote Sent-Waiting",
    quote_approved_awaiting: "Quote Approved – Awaiting",
    post_visit_confirmation: "Post Visit Confirmation",
    activate_customer: "Activate Customer",
    quote_sent_need_follow_up: "Quote Sent - Need Follow Up",
    needs_quote: "Needs Quote",
    tech_making_quote: "Tech Making Quote",
    quote_change: "Quote Change",
    waiting_customer_response: "Waiting Customer Response",
    need_tech: "Need Tech",
    scheduled: "Scheduled",
    tech_conversate_cx: "Tech Conversate Cx",
    job_in_progress: "Job in Progress",
    needs_reschedule: "Needs Reschedule",
    job_done: "Job Done",
    payment_pending: "Payment Pending",
    cancellation_requested: "Cancellation Pending",
    cancelled: "Cancelled",
    paid: "Paid",
    partial_paid: "Partial Paid",
    payment_requested: "Paid Approval Pending",
    scammed: "Scammed",
    pending_to_send: "Quote Pending to Send",
    quote_updated: "Quote Updated",
  };

  // Badge colour groups (sidepanel.css .status-badge--*).
  const GROUPS = {
    urgent: ["urgent_job", "need_tech"],
    quote: ["pending_to_send", "quote_updated", "needs_quote", "tech_making_quote", "quote_change"],
    waiting: ["quote_sent_waiting", "quote_sent_need_follow_up", "post_visit_quote_sent_waiting", "waiting_customer_response", "waiting_complete_details", "quote_approved_awaiting", "post_visit_confirmation", "activate_customer"],
    scheduled: ["scheduled", "tech_conversate_cx", "needs_reschedule"],
    progress: ["job_in_progress"],
    payment: ["payment_pending", "payment_requested", "partial_paid"],
    done: ["job_done", "paid"],
    cancelled: ["cancelled", "cancellation_requested", "scammed"],
  };

  const AI_TITLES = {
    tech_conversate_cx: "Set by AI: the technician and the customer both said they talked",
    job_in_progress: "Set by AI: the work has started (arrived, on site or working)",
    payment_pending: "Set by AI: the technician said the job is completed",
  };

  function label(status) {
    const value = String(status ?? "").trim();
    if (!value || value === "default") return "Default";
    return LABELS[value] || value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function badgeClass(status) {
    const value = String(status ?? "");
    for (const [group, statuses] of Object.entries(GROUPS)) {
      if (statuses.includes(value)) return `status-badge--${group}`;
    }
    return "status-badge--default";
  }

  /** The AI tag's text when the AI check set the lead's current status, else null. */
  function aiTitle(lead) {
    return lead && lead.statusSource === "ai" && lead.status ? AI_TITLES[lead.status] || null : null;
  }

  return { LABELS, label, badgeClass, aiTitle };
})();
