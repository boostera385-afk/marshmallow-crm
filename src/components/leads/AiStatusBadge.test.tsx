import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import AiStatusBadge from "./AiStatusBadge";

afterEach(cleanup);

it("marks a Job in Progress the AI set", () => {
  render(<AiStatusBadge lead={{ status: "job_in_progress", status_source: "ai" }} />);
  expect(screen.getByLabelText(/Set by AI/)).toHaveTextContent("AI");
});

it.each([
  { status: "job_in_progress", status_source: null },
  { status: "job_in_progress" },
  { status: "payment_pending", status_source: "ai" },
])("shows nothing when a person set the status: %o", (lead) => {
  const { container } = render(<AiStatusBadge lead={lead} />);
  expect(container).toBeEmptyDOMElement();
});
