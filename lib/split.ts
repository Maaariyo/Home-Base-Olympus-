// Shared expenses ("Split"): types and pure maths. Money is always an integer number of minor units
// (paise, cents), so every split adds up exactly; nothing here touches React or the network.
import { csvCell } from "./timetable-import.ts";

export type GroupKind = "TRIP" | "HOME" | "COUPLE" | "OTHER";
export type SplitMode = "EQUAL" | "EXACT" | "PERCENT" | "SHARES";
export type SplitRepeat = "NONE" | "WEEKLY" | "FORTNIGHTLY" | "MONTHLY" | "YEARLY";

export interface SplitGroup {
  id: string;
  created_by: string | null;
  name: string;
  kind: GroupKind;
  currency: string;
  simplify: boolean;
  created_at: string;
  updated_at: string;
}

/** A person in a group. `user_id` is null until someone joins with the invite link (`invite_token`). */
export interface SplitMember {
  id: string;
  group_id: string;
  user_id: string | null;
  name: string;
  invite_token: string | null;
  left_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SplitExpense {
  id: string;
  group_id: string;
  description: string;
  category: string;
  spent_on: string;
  /** Minor units (paise). */
  amount: number;
  /** A settle-up payment between two people rather than a shared cost. */
  is_payment: boolean;
  split_mode: SplitMode;
  notes: string;
  repeat: SplitRepeat;
  /** For an automatically created repeat: the expense it repeats. */
  repeat_of: string | null;
  created_by: string | null;
  updated_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  created_at: string;
  updated_at: string;
}

/** One person's part in one expense: what they paid and what they owe, in minor units. */
export interface SplitShare {
  expense_id: string;
  member_id: string;
  paid: number;
  owed: number;
  /** What was typed for this person (a percentage or a number of shares), to reopen the editor faithfully. */
  input: number | null;
}

export interface SplitData {
  /** This account's user id ("demo" in demo mode). */
  me: string | null;
  groups: SplitGroup[];
  members: SplitMember[];
  expenses: SplitExpense[];
  shares: SplitShare[];
  offlineSince?: string;
}

export interface ExpenseInput {
  id: string;
  group_id: string;
  description: string;
  category: string;
  spent_on: string;
  amount: number;
  is_payment: boolean;
  split_mode: SplitMode;
  notes: string;
  repeat: SplitRepeat;
  shares: Omit<SplitShare, "expense_id">[];
}

/** localStorage key for an invite link opened while signed out, so it still works after sign-in. */
export const PENDING_JOIN = "home-base-pending-join";

export const CURRENCIES = ["INR", "USD", "EUR", "GBP", "AED", "SGD", "AUD", "CAD", "JPY"];
export const CATEGORIES = ["General", "Food", "Groceries", "Travel", "Stay", "Transport", "Rent", "Utilities", "Entertainment", "Shopping", "Other"];
// 1 billion in major units (100 crore). Low enough that a group's 10,000 expenses still add up exactly in JavaScript.
export const MAX_AMOUNT = 100_000_000_000;
/** Currencies without a minor unit. */
const WHOLE = new Set(["JPY"]);
export const minorDigits = (currency: string) => (WHOLE.has(currency) ? 0 : 2);

/** "1,234.50" -> 123450 (minor units), or null if it is not a positive amount with at most two decimals. */
export function toMinor(input: string, currency = "INR"): number | null {
  const s = input.replace(/[,\s]/g, "");
  const digits = minorDigits(currency);
  const m = s.match(digits ? /^(\d+)(?:\.(\d{1,2}))?$/ : /^(\d+)$/);
  if (!m) return null;
  const minor = Number(m[1]) * 10 ** digits + Number((m[2] ?? "").padEnd(digits, "0") || 0);
  return minor > 0 && minor <= MAX_AMOUNT ? minor : null;
}

export function formatMoney(minor: number, currency: string): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: minorDigits(currency), maximumFractionDigits: minorDigits(currency) }).format(minor / 10 ** minorDigits(currency));
}

/** Minor units -> "1234.50" for an input box. */
export const minorToInput = (minor: number, currency: string) => (minor / 10 ** minorDigits(currency)).toFixed(minorDigits(currency));

/**
 * Splits `total` in proportion to integer `weights`, exactly: everyone gets the rounded-down share, and the
 * units left over go to the largest fractions (ties: the order given). BigInt keeps large products exact.
 */
export function splitByWeights(total: number, weights: [string, number][]): Map<string, number> {
  const sum = weights.reduce((a, [, w]) => a + BigInt(w), 0n);
  const out = new Map<string, number>();
  if (sum <= 0n) return out;
  const parts = weights.map(([id, w], i) => {
    const exact = BigInt(total) * BigInt(w);
    return { id, i, base: exact / sum, rem: exact % sum };
  });
  let left = BigInt(total) - parts.reduce((a, p) => a + p.base, 0n);
  for (const p of [...parts].sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.i - b.i))) {
    if (left <= 0n) break;
    p.base += 1n;
    left -= 1n;
  }
  for (const p of parts) out.set(p.id, Number(p.base));
  return out;
}

export const splitEqual = (total: number, ids: string[]) => splitByWeights(total, ids.map((id) => [id, 1]));

/** Percentages with up to two decimals -> integer basis points; null unless they add up to exactly 100. */
export function percentWeights(percents: [string, number][]): [string, number][] | null {
  const bp = percents.map(([id, p]) => [id, Math.round(p * 100)] as [string, number]);
  return bp.every(([, w]) => w >= 0) && bp.reduce((a, [, w]) => a + w, 0) === 10000 ? bp : null;
}

/** Share counts (up to three decimals, e.g. 1.5) -> integer weights. */
export const shareWeights = (shares: [string, number][]): [string, number][] => shares.map(([id, s]) => [id, Math.round(s * 1000)]);

/** Why an expense cannot be saved, or null. The database runs the same checks (schema.sql). */
export function checkExpense(e: ExpenseInput, allowed: Set<string>): string | null {
  const desc = e.description.trim();
  if (!desc || desc.length > 120) return "Add a description (up to 120 characters).";
  if (!Number.isInteger(e.amount) || e.amount <= 0 || e.amount > MAX_AMOUNT) return "Enter an amount.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.spent_on) || e.spent_on < "2000-01-01" || e.spent_on > "2100-12-31") return "Choose a date between 2000 and 2100.";
  if (!e.shares.length) return "Choose who paid and who it's for.";
  if (new Set(e.shares.map((s) => s.member_id)).size !== e.shares.length) return "Each person can appear once.";
  if (e.shares.some((s) => !allowed.has(s.member_id))) return "Someone in this expense is not in the group.";
  if (e.shares.some((s) => !Number.isInteger(s.paid) || !Number.isInteger(s.owed) || s.paid < 0 || s.owed < 0)) return "Amounts must be positive.";
  const paid = e.shares.reduce((a, s) => a + s.paid, 0);
  const owed = e.shares.reduce((a, s) => a + s.owed, 0);
  if (paid !== e.amount) return "What people paid must add up to the total.";
  if (owed !== e.amount) return "The split must add up to the total.";
  if (e.is_payment) {
    const from = e.shares.filter((s) => s.paid > 0);
    const to = e.shares.filter((s) => s.owed > 0);
    if (from.length !== 1 || to.length !== 1 || from[0].member_id === to[0].member_id) return "A payment goes from one person to another.";
  }
  return null;
}

/** Each member's balance: positive = is owed money, negative = owes. Deleted expenses don't count. */
export function netBalances(expenses: SplitExpense[], shares: SplitShare[]): Map<string, number> {
  const live = new Set(expenses.filter((e) => !e.deleted_at).map((e) => e.id));
  const net = new Map<string, number>();
  for (const s of shares) if (live.has(s.expense_id)) net.set(s.member_id, (net.get(s.member_id) ?? 0) + s.paid - s.owed);
  return net;
}

export interface Debt {
  from: string;
  to: string;
  amount: number;
}

/** The fewest payments that settle everyone (largest debt to largest credit first). */
export function simplifyDebts(net: Map<string, number>): Debt[] {
  const owed = [...net].filter(([, v]) => v > 0).map(([id, v]) => ({ id, v }));
  const owes = [...net].filter(([, v]) => v < 0).map(([id, v]) => ({ id, v: -v }));
  const out: Debt[] = [];
  const byAmount = (a: { id: string; v: number }, b: { id: string; v: number }) => b.v - a.v || a.id.localeCompare(b.id);
  while (owed.length && owes.length) {
    owed.sort(byAmount);
    owes.sort(byAmount);
    const amount = Math.min(owed[0].v, owes[0].v);
    out.push({ from: owes[0].id, to: owed[0].id, amount });
    owed[0].v -= amount;
    owes[0].v -= amount;
    if (!owed[0].v) owed.shift();
    if (!owes[0].v) owes.shift();
  }
  return out;
}

/**
 * Who owes whom without simplifying: inside each expense, each person who owes pays the people who are owed
 * in proportion to what they are owed; then debts between the same two people cancel out.
 */
export function originalDebts(expenses: SplitExpense[], shares: SplitShare[]): Debt[] {
  const byExpense = new Map<string, SplitShare[]>();
  for (const s of shares) byExpense.set(s.expense_id, [...(byExpense.get(s.expense_id) ?? []), s]);
  const pair = new Map<string, number>(); // "a|b" with a < b: positive = a owes b
  for (const e of expenses) {
    if (e.deleted_at) continue;
    const parts = byExpense.get(e.id) ?? [];
    const creditors = parts.filter((s) => s.paid > s.owed).map((s) => [s.member_id, s.paid - s.owed] as [string, number]);
    for (const d of parts.filter((s) => s.owed > s.paid)) {
      for (const [to, amount] of splitByWeights(d.owed - d.paid, creditors)) {
        const [a, b, sign] = d.member_id < to ? [d.member_id, to, 1] : [to, d.member_id, -1];
        pair.set(`${a}|${b}`, (pair.get(`${a}|${b}`) ?? 0) + sign * amount);
      }
    }
  }
  return [...pair]
    .filter(([, v]) => v !== 0)
    .map(([k, v]) => {
      const [a, b] = k.split("|");
      return v > 0 ? { from: a, to: b, amount: v } : { from: b, to: a, amount: -v };
    })
    .sort((x, y) => y.amount - x.amount);
}

/** Date of the latest copy of a repeating expense (deleted ones count), or its own date. */
export const lastCopy = (expenses: SplitExpense[], t: SplitExpense) =>
  expenses.reduce((max, e) => (e.repeat_of === t.id && e.spent_on > max ? e.spent_on : max), t.spent_on);

/**
 * Dates of a repeating expense after `after` (default: its own date) up to `until`, at most `max` per call.
 * Counted from `start`, so months still clamp to their last day (31 Jan -> 28 Feb -> 31 Mar).
 */
export function repeatDates(start: string, repeat: SplitRepeat, until: string, max = 60, after = start): string[] {
  if (repeat === "NONE") return [];
  const [y, m, d] = start.split("-").map(Number);
  const out: string[] = [];
  for (let n = 1; out.length < max; n++) {
    let date: Date;
    if (repeat === "WEEKLY" || repeat === "FORTNIGHTLY") date = new Date(Date.UTC(y, m - 1, d + n * (repeat === "WEEKLY" ? 7 : 14)));
    else {
      const months = repeat === "MONTHLY" ? n : 12 * n;
      const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
      date = new Date(Date.UTC(y, m - 1 + months, Math.min(d, last)));
    }
    const iso = date.toISOString().slice(0, 10);
    if (iso > until) break;
    if (iso > after) out.push(iso);
  }
  return out;
}

export interface ActivityItem {
  at: string;
  who: string | null;
  verb: "added" | "edited" | "deleted";
  expense: SplitExpense;
}

/** Recent changes in a group, newest first, from the expenses' own timestamps. */
export function activity(expenses: SplitExpense[], limit = 30): ActivityItem[] {
  const items: ActivityItem[] = [];
  for (const e of expenses) {
    items.push({ at: e.created_at, who: e.created_by, verb: "added", expense: e });
    if (e.updated_at > e.created_at && e.updated_by && !e.deleted_at) items.push({ at: e.updated_at, who: e.updated_by, verb: "edited", expense: e });
    if (e.deleted_at) items.push({ at: e.deleted_at, who: e.deleted_by, verb: "deleted", expense: e });
  }
  return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

/**
 * A group's expenses as CSV: one row per expense, then one column per person with their net effect
 * (positive = they are owed), and a final balance row. Cells are made safe for spreadsheets.
 */
export function groupCsv(group: SplitGroup, members: SplitMember[], expenses: SplitExpense[], shares: SplitShare[]): string {
  const people = members.filter((m) => m.group_id === group.id);
  const digits = minorDigits(group.currency);
  const major = (minor: number) => (minor / 10 ** digits).toFixed(digits);
  const live = expenses.filter((e) => e.group_id === group.id && !e.deleted_at).sort((a, b) => a.spent_on.localeCompare(b.spent_on) || a.created_at.localeCompare(b.created_at));
  const rows = [["Date", "Description", "Category", "Cost", "Currency", ...people.map((p) => p.name)]];
  for (const e of live) {
    const mine = new Map(shares.filter((s) => s.expense_id === e.id).map((s) => [s.member_id, s.paid - s.owed]));
    rows.push([e.spent_on, e.is_payment ? `Payment: ${e.description}` : e.description, e.is_payment ? "Payment" : e.category, major(e.amount), group.currency, ...people.map((p) => major(mine.get(p.id) ?? 0))]);
  }
  const net = netBalances(live, shares);
  rows.push(["", "Total balance", "", "", group.currency, ...people.map((p) => major(net.get(p.id) ?? 0))]);
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}
