// Shared-expense maths. Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activity,
  checkExpense,
  groupCsv,
  lastCopy,
  netBalances,
  originalDebts,
  percentWeights,
  repeatDates,
  shareWeights,
  simplifyDebts,
  splitByWeights,
  splitEqual,
  toMinor,
  type ExpenseInput,
  type SplitExpense,
  type SplitGroup,
  type SplitMember,
  type SplitShare,
} from "./split.ts";

const obj = (m: Map<string, number>) => Object.fromEntries(m);

test("amounts: typed text to whole paise", () => {
  assert.deepEqual(["1,234.50", "0.1", "12", " 7.05 "].map((s) => toMinor(s)), [123450, 10, 1200, 705]);
  assert.deepEqual(["12.345", "-5", "0", "abc", "1e3", ""].map((s) => toMinor(s)), [null, null, null, null, null, null]);
  assert.equal(toMinor("1000", "JPY"), 1000);
  assert.equal(toMinor("10.5", "JPY"), null);
  assert.equal(toMinor("99999999999"), null); // above the maximum
  assert.equal(toMinor("1000000000"), 100_000_000_000); // ₹100 crore is the most one expense can be
  assert.equal(toMinor("1000000000.01"), null);
});

test("splits always add up exactly; leftover paise go to the largest fractions", () => {
  assert.deepEqual(obj(splitEqual(100, ["a", "b", "c"])), { a: 34, b: 33, c: 33 });
  assert.deepEqual(obj(splitEqual(1, ["a", "b", "c"])), { a: 1, b: 0, c: 0 });
  const pct = percentWeights([["a", 33.33], ["b", 33.33], ["c", 33.34]])!;
  assert.deepEqual(obj(splitByWeights(1000, pct)), { a: 333, b: 333, c: 334 });
  assert.equal(percentWeights([["a", 50], ["b", 49.99]]), null); // must total exactly 100
  assert.deepEqual(obj(splitByWeights(600, shareWeights([["a", 1.5], ["b", 1]]))), { a: 360, b: 240 });
  // Huge totals stay exact (BigInt inside).
  const big = splitByWeights(999_999_999_999, [["a", 3333], ["b", 3333], ["c", 3334]]);
  assert.equal([...big.values()].reduce((x, y) => x + y, 0), 999_999_999_999);
});

const share = (member_id: string, paid: number, owed: number) => ({ member_id, paid, owed, input: null });
const input = (shares: ReturnType<typeof share>[], extra: Partial<ExpenseInput> = {}): ExpenseInput => ({
  id: "e",
  group_id: "g",
  description: "Dinner",
  category: "Food",
  spent_on: "2026-12-01",
  amount: 300,
  is_payment: false,
  split_mode: "EQUAL",
  notes: "",
  repeat: "NONE",
  shares,
  ...extra,
});

test("expense checks match the database's", () => {
  const all = new Set(["a", "b", "c"]);
  assert.equal(checkExpense(input([share("a", 300, 100), share("b", 0, 100), share("c", 0, 100)]), all), null);
  assert.match(checkExpense(input([share("a", 200, 100), share("b", 0, 200)]), all)!, /paid must add up/);
  assert.match(checkExpense(input([share("a", 300, 100), share("b", 0, 100)]), all)!, /split must add up/);
  assert.match(checkExpense(input([share("a", 300, 150), share("a", 0, 150)]), all)!, /once/);
  assert.match(checkExpense(input([share("a", 300, 150), share("x", 0, 150)]), all)!, /not in the group/);
  assert.match(checkExpense(input([share("a", 300, 300)], { is_payment: true }), all)!, /one person to another/);
  assert.equal(checkExpense(input([share("a", 300, 0), share("b", 0, 300)], { is_payment: true }), all), null);
  assert.match(checkExpense(input([share("a", 300, 300)], { description: "  " }), all)!, /description/);
  assert.match(checkExpense(input([share("a", 300, 300)], { spent_on: "0001-01-01" }), all)!, /between 2000 and 2100/);
  assert.match(checkExpense(input([share("a", 300, 300)], { spent_on: "" }), all)!, /between 2000 and 2100/);
});

const row = { created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", created_by: "u1", updated_by: null, deleted_at: null, deleted_by: null };
const expense = (id: string, amount: number, extra: Partial<SplitExpense> = {}): SplitExpense => ({
  ...row,
  id,
  group_id: "g",
  description: id,
  category: "Food",
  spent_on: "2026-12-01",
  amount,
  is_payment: false,
  split_mode: "EQUAL",
  notes: "",
  repeat: "NONE",
  repeat_of: null,
  ...extra,
});
const s = (expense_id: string, member_id: string, paid: number, owed: number): SplitShare => ({ expense_id, member_id, paid, owed, input: null });

test("balances, original debts and simplified debts", () => {
  // A pays 300 for all three; B pays 300 for all three. A deleted expense never counts.
  const expenses = [expense("e1", 300), expense("e2", 300), expense("gone", 900, { deleted_at: "2026-12-02T00:00:00Z" })];
  const shares = [s("e1", "A", 300, 100), s("e1", "B", 0, 100), s("e1", "C", 0, 100), s("e2", "A", 0, 100), s("e2", "B", 300, 100), s("e2", "C", 0, 100), s("gone", "C", 900, 0), s("gone", "A", 0, 900)];
  assert.deepEqual(obj(netBalances(expenses, shares)), { A: 100, B: 100, C: -200 });
  // A and B owe each other 100 and cancel out; C owes each of them 100.
  assert.deepEqual(originalDebts(expenses, shares), [{ from: "C", to: "A", amount: 100 }, { from: "C", to: "B", amount: 100 }]);
  assert.deepEqual(simplifyDebts(netBalances(expenses, shares)), [{ from: "C", to: "A", amount: 100 }, { from: "C", to: "B", amount: 100 }]);
  // A chain A owes B, B owes C becomes one payment from A to C.
  assert.deepEqual(simplifyDebts(new Map([["A", -100], ["B", 0], ["C", 100]])), [{ from: "A", to: "C", amount: 100 }]);
  // Two payers: A paid 200, B paid 100, split three ways: only C owes, and only A is owed.
  const two = [expense("t", 300)];
  const twoShares = [s("t", "A", 200, 100), s("t", "B", 100, 100), s("t", "C", 0, 100)];
  assert.deepEqual(originalDebts(two, twoShares), [{ from: "C", to: "A", amount: 100 }]);
  // A settle-up payment clears the debt.
  const paid = [...expenses, expense("pay", 200, { is_payment: true })];
  const paidShares = [...shares, s("pay", "C", 200, 0), s("pay", "A", 0, 100), s("pay", "B", 0, 100)];
  assert.deepEqual(simplifyDebts(netBalances(paid, paidShares)), []);
});

test("simplified debts never need more payments than people minus one", () => {
  const net = new Map([["a", 500], ["b", -120], ["c", -80], ["d", 300], ["e", -600]]);
  const debts = simplifyDebts(net);
  assert.ok(debts.length <= 4);
  const after = new Map(net);
  for (const d of debts) {
    after.set(d.from, after.get(d.from)! + d.amount);
    after.set(d.to, after.get(d.to)! - d.amount);
  }
  assert.ok([...after.values()].every((v) => v === 0), "everyone ends at zero");
});

test("repeating expenses: monthly clamps to the month's last day; yearly from 29 Feb", () => {
  assert.deepEqual(repeatDates("2026-01-31", "MONTHLY", "2026-05-31"), ["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]);
  assert.deepEqual(repeatDates("2026-12-01", "WEEKLY", "2026-12-22"), ["2026-12-08", "2026-12-15", "2026-12-22"]);
  assert.deepEqual(repeatDates("2026-12-01", "FORTNIGHTLY", "2026-12-31"), ["2026-12-15", "2026-12-29"]);
  assert.deepEqual(repeatDates("2024-02-29", "YEARLY", "2026-12-31"), ["2025-02-28", "2026-02-28"]);
  assert.deepEqual(repeatDates("2026-12-01", "NONE", "2027-12-01"), []);
  assert.equal(repeatDates("2020-01-01", "WEEKLY", "2030-01-01").length, 60); // at most 60 per run
  // The next run carries on after the latest copy, so a weekly bill keeps going past 60 weeks.
  const next = repeatDates("2020-01-01", "WEEKLY", "2030-01-01", 60, "2021-02-24");
  assert.deepEqual([next[0], next.length], ["2021-03-03", 60]);
  // Clamping still counts from the first date: after 30 Apr comes 31 May, not 30 May.
  assert.deepEqual(repeatDates("2026-01-31", "MONTHLY", "2026-06-30", 60, "2026-04-30"), ["2026-05-31", "2026-06-30"]);
  const t = expense("t", 100, { repeat: "WEEKLY" });
  assert.equal(lastCopy([t, expense("c1", 100, { repeat_of: "t", spent_on: "2026-12-15" }), expense("c2", 100, { repeat_of: "t", spent_on: "2026-12-08", deleted_at: "x" })], t), "2026-12-15");
  assert.equal(lastCopy([t], t), t.spent_on);
});

test("activity lists additions, edits and deletions, newest first", () => {
  const items = activity([
    expense("a", 100),
    expense("b", 100, { created_at: "2026-12-02T00:00:00Z", updated_at: "2026-12-03T00:00:00Z", updated_by: "u2" }),
    expense("c", 100, { created_at: "2026-12-01T09:00:00Z", deleted_at: "2026-12-04T00:00:00Z", deleted_by: "u3", updated_at: "2026-12-04T00:00:00Z", updated_by: "u3" }),
  ]);
  assert.deepEqual(items.map((i) => `${i.verb} ${i.expense.id}`), ["deleted c", "edited b", "added b", "added a", "added c"]);
});

test("group CSV: one column per person, a balance row, spreadsheet-safe text", () => {
  const group: SplitGroup = { id: "g", created_by: "u1", name: "Goa", kind: "TRIP", currency: "INR", simplify: true, created_at: "", updated_at: "" };
  const m = (id: string, name: string): SplitMember => ({ id, group_id: "g", user_id: null, name, invite_token: null, left_at: null, created_at: "", updated_at: "" });
  const csv = groupCsv(group, [m("A", "Asha"), m("B", "=Bob")], [expense("e1", 30000, { description: "Taxi, airport" })], [s("e1", "A", 30000, 15000), s("e1", "B", 0, 15000)]);
  assert.equal(csv, "Date,Description,Category,Cost,Currency,Asha,'=Bob\n2026-12-01,\"Taxi, airport\",Food,300.00,INR,150.00,-150.00\n,Total balance,,,INR,150.00,-150.00\n");
});

test("CSV guard: formulas are neutralised, negative numbers stay numbers", async () => {
  const { csvCell } = await import("./timetable-import.ts");
  assert.deepEqual(["-150.00", "+5", "=SUM(A1)", "-cmd", "@x", "+1+1"].map(csvCell), ["-150.00", "+5", "'=SUM(A1)", "'-cmd", "'@x", "'+1+1"]);
});
