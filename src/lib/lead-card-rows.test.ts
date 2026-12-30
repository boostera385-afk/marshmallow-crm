import { expect, it } from "vitest";
import { currentCardRow, mergeCardRows, staleCardIds, staleCardKey } from "./lead-card-rows";

const row = (id: string, updated_at: string | null, extra: object = {}) => ({ id, updated_at, ...extra });
const OLD = "2026-12-30T04:27:42+00:00";
const NEW = "2026-12-30T04:30:58.133+00:00";

it("puts newer list values over the card row, and never older ones", () => {
  expect(currentCardRow(row("a", NEW, { status: "new" }), row("a", OLD, { status: "old", amount: 5 }))).toEqual({ id: "a", updated_at: NEW, status: "new", amount: 5 });
  const card = row("a", NEW, { status: "new" });
  expect(currentCardRow(row("a", OLD, { status: "old" }), card)).toBe(card);
  expect(currentCardRow(row("a", null), card)).toBe(card);
});

it("asks only for cards that are on screen, loaded and out of date", () => {
  const cards = { a: row("a", OLD), b: row("b", NEW) };
  const key = staleCardKey([row("a", NEW), row("b", NEW), row("c", NEW)], cards);
  expect(staleCardIds(key)).toEqual(["a"]);
  expect(staleCardIds("")).toEqual([]);
});

it("ignores a late answer that is older, and rows no longer on screen", () => {
  const cards = { a: row("a", NEW) };
  expect(mergeCardRows(cards, [row("a", OLD), row("gone", NEW)])).toBe(cards);
});
