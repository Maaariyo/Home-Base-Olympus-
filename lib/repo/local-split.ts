// Demo mode for Split: the same rules as the database functions in schema.sql, kept in localStorage.
// There are no other accounts in demo mode, so invite links cannot be used here.
import { addDays, today } from "../dates";
import { checkExpense, lastCopy, netBalances, repeatDates, splitEqual, type ExpenseInput, type GroupKind, type SplitData, type SplitExpense, type SplitGroup, type SplitMember } from "../split";
import { ConflictError } from "./types";

const KEY = "home-base-demo-split-v1";
const ME = "demo";
const nowIso = () => new Date().toISOString();
const fail = (message: string) => {
  throw new Error(message);
};

function read(): SplitData {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as SplitData;
  } catch {
    /* fall through to the sample */
  }
  const seed = seedSplit();
  write(seed);
  return seed;
}

function write(d: SplitData) {
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    /* storage blocked: the demo keeps working until reload */
  }
}

const member = (group_id: string, name: string, user_id: string | null = null): SplitMember => ({
  id: crypto.randomUUID(),
  group_id,
  user_id,
  name,
  invite_token: user_id ? null : crypto.randomUUID(),
  left_at: null,
  created_at: nowIso(),
  updated_at: nowIso(),
});

const balanceOf = (d: SplitData, memberId: string) => netBalances(d.expenses, d.shares).get(memberId) ?? 0;
const leftIn = (d: SplitData, expenseId: string) => {
  const left = new Set(d.members.filter((m) => m.left_at).map((m) => m.id));
  return d.shares.filter((s) => s.expense_id === expenseId && left.has(s.member_id));
};

function requireGroup(d: SplitData, id: string | undefined) {
  const g = d.groups.find((x) => x.id === id);
  if (!g) fail("You are not in this group");
  return g!;
}

export const localSplit = {
  async load(): Promise<SplitData> {
    const d = read();
    // Repeat copies that are due, once each (as split_generate_repeats does).
    for (const t of d.expenses.filter((e) => e.repeat !== "NONE" && !e.repeat_of && !e.deleted_at && !leftIn(d, e.id).length)) {
      for (const date of repeatDates(t.spent_on, t.repeat, today(), 60, lastCopy(d.expenses, t))) {
        const id = crypto.randomUUID();
        d.expenses.push({ ...t, id, spent_on: date, repeat: "NONE", repeat_of: t.id, created_at: nowIso(), updated_at: nowIso() });
        d.shares.push(...d.shares.filter((s) => s.expense_id === t.id).map((s) => ({ ...s, expense_id: id })));
      }
    }
    write(d);
    return d;
  },

  async createGroup(g: { name: string; kind: GroupKind; currency: string; myName: string; people: string[] }) {
    const d = read();
    const group: SplitGroup = { id: crypto.randomUUID(), created_by: ME, name: g.name.trim(), kind: g.kind, currency: g.currency, simplify: true, created_at: nowIso(), updated_at: nowIso() };
    d.groups.push(group);
    d.members.push(member(group.id, g.myName.trim(), ME), ...g.people.filter((p) => p.trim()).map((p) => member(group.id, p.trim())));
    write(d);
    return group.id;
  },

  async updateGroup(id: string, g: { name: string; kind: GroupKind; simplify: boolean }) {
    const d = read();
    Object.assign(requireGroup(d, id), { name: g.name.trim(), kind: g.kind, simplify: g.simplify, updated_at: nowIso() });
    write(d);
  },

  async addMember(groupId: string, name: string) {
    const d = read();
    requireGroup(d, groupId);
    if (d.members.filter((m) => m.group_id === groupId && !m.left_at).length >= 50) fail("A group can have up to 50 people");
    d.members.push(member(groupId, name.trim()));
    write(d);
  },

  async renameMember(memberId: string, name: string) {
    const d = read();
    const m = d.members.find((x) => x.id === memberId && !x.left_at) ?? fail("Not found");
    if (m!.user_id && m!.user_id !== ME) fail("People who have joined choose their own name.");
    Object.assign(m!, { name: name.trim(), updated_at: nowIso() });
    write(d);
  },

  async resetInvite(memberId: string) {
    const d = read();
    const m = d.members.find((x) => x.id === memberId && !x.user_id) ?? fail("This person has already joined");
    m!.invite_token = crypto.randomUUID();
    write(d);
  },

  async removeMember(memberId: string) {
    const d = read();
    const m = d.members.find((x) => x.id === memberId && !x.left_at) ?? fail("Not found");
    if (m!.user_id && m!.user_id !== ME) fail(`${m!.name} has joined this group, so only they can leave it.`);
    if (balanceOf(d, m!.id)) fail(`${m!.name} still has a balance in this group. Settle up first.`);
    const repeating = new Set(d.expenses.filter((e) => e.repeat !== "NONE" && !e.deleted_at).map((e) => e.id));
    if (d.shares.some((s) => s.member_id === m!.id && repeating.has(s.expense_id))) fail(`${m!.name} is part of a repeating expense. Stop it repeating first.`);
    if (d.shares.some((s) => s.member_id === m!.id)) Object.assign(m!, { left_at: nowIso(), invite_token: null });
    else d.members = d.members.filter((x) => x.id !== m!.id);
    if (m!.user_id === ME) d.groups = d.groups.filter((g) => g.id !== m!.group_id); // leaving your own demo group removes it
    write(d);
  },

  async inviteInfo() {
    return null;
  },

  async joinGroup(): Promise<string> {
    return fail("Invite links work once the site is connected to Supabase.");
  },

  async saveExpense(e: ExpenseInput, seen: string | null) {
    const d = read();
    requireGroup(d, e.group_id);
    const old = d.expenses.find((x) => x.id === e.id);
    const inThis = new Set(d.shares.filter((s) => s.expense_id === e.id).map((s) => s.member_id));
    const allowed = new Set(d.members.filter((m) => m.group_id === e.group_id && (!m.left_at || inThis.has(m.id))).map((m) => m.id));
    const problem = checkExpense(e, allowed);
    if (problem) fail(problem);
    const { shares, ...fields } = e;
    if (old) {
      if (old.group_id !== e.group_id) fail("Not found");
      if (old.deleted_at) fail("This expense was deleted.");
      if (old.updated_at !== seen) throw new ConflictError();
      const frozen = leftIn(d, e.id);
      if (frozen.length && (e.repeat !== "NONE" || frozen.some((f) => !shares.some((s) => s.member_id === f.member_id && s.paid === f.paid && s.owed === f.owed))))
        fail("Someone in this expense has left the group, so their part cannot change.");
      if (old.repeat_of) fields.repeat = "NONE";
      Object.assign(old, { ...fields, description: e.description.trim(), updated_by: ME, updated_at: nowIso() });
      d.shares = d.shares.filter((s) => s.expense_id !== e.id);
    } else {
      const created: SplitExpense = { ...fields, description: e.description.trim(), repeat_of: null, created_by: ME, updated_by: ME, deleted_at: null, deleted_by: null, created_at: nowIso(), updated_at: nowIso() };
      d.expenses.push(created);
    }
    d.shares.push(...shares.map((s) => ({ ...s, expense_id: e.id })));
    write(d);
  },

  async deleteExpense(id: string) {
    const d = read();
    const e = d.expenses.find((x) => x.id === id && !x.deleted_at) ?? fail("Not found");
    if (leftIn(d, id).length) fail("Someone in this expense has left the group, so it cannot be deleted.");
    Object.assign(e!, { deleted_at: nowIso(), deleted_by: ME, updated_by: ME, updated_at: nowIso() });
    write(d);
  },

  async restoreExpense(id: string) {
    const d = read();
    const e = d.expenses.find((x) => x.id === id && x.deleted_at) ?? fail("Not found");
    const left = new Set(d.members.filter((m) => m.left_at).map((m) => m.id));
    if (d.shares.some((s) => s.expense_id === id && left.has(s.member_id))) fail("Someone in this expense has left the group, so it cannot come back.");
    Object.assign(e!, { deleted_at: null, deleted_by: null, updated_by: ME, updated_at: nowIso() });
    write(d);
  },

  async deleteGroup(id: string) {
    const d = read();
    requireGroup(d, id);
    d.groups = d.groups.filter((g) => g.id !== id);
    const expenses = new Set(d.expenses.filter((e) => e.group_id === id).map((e) => e.id));
    d.members = d.members.filter((m) => m.group_id !== id);
    d.expenses = d.expenses.filter((e) => e.group_id !== id);
    d.shares = d.shares.filter((s) => !expenses.has(s.expense_id));
    write(d);
  },
};

export function resetDemoSplit() {
  localStorage.removeItem(KEY);
}

/** A sample trip and a flat with a monthly bill, so the section has something to show. */
function seedSplit(): SplitData {
  const d: SplitData = { me: ME, groups: [], members: [], expenses: [], shares: [] };
  const t0 = today();
  const group = (name: string, kind: GroupKind): SplitGroup => ({ id: crypto.randomUUID(), created_by: ME, name, kind, currency: "INR", simplify: true, created_at: nowIso(), updated_at: nowIso() });
  const goa = group("Goa trip", "TRIP");
  const flat = group("Flat 4B", "HOME");
  d.groups.push(goa, flat);
  const [me, aditi, rahul, kabir] = [member(goa.id, "Me", ME), member(goa.id, "Aditi"), member(goa.id, "Rahul"), member(goa.id, "Kabir")];
  const [me2, kabir2] = [member(flat.id, "Me", ME), member(flat.id, "Kabir")];
  d.members.push(me, aditi, rahul, kabir, me2, kabir2);
  const add = (g: SplitGroup, description: string, category: string, daysAgo: number, amount: number, payer: SplitMember, owed: [SplitMember, number][] | SplitMember[], extra: Partial<SplitExpense> = {}) => {
    const id = crypto.randomUUID();
    const owedMap = Array.isArray(owed[0]) ? new Map((owed as [SplitMember, number][]).map(([m, v]) => [m.id, v])) : splitEqual(amount, (owed as SplitMember[]).map((m) => m.id));
    d.expenses.push({ id, group_id: g.id, description, category, spent_on: addDays(t0, -daysAgo), amount, is_payment: false, split_mode: Array.isArray(owed[0]) ? "EXACT" : "EQUAL", notes: "", repeat: "NONE", repeat_of: null, created_by: ME, updated_by: ME, deleted_at: null, deleted_by: null, created_at: nowIso(), updated_at: nowIso(), ...extra });
    const ids = new Set([payer.id, ...owedMap.keys()]);
    for (const m of ids) d.shares.push({ expense_id: id, member_id: m, paid: m === payer.id ? amount : 0, owed: owedMap.get(m) ?? 0, input: null });
  };
  const all = [me, aditi, rahul, kabir];
  add(goa, "Villa booking", "Stay", 12, 2400000, me, all);
  add(goa, "Dinner at the beach shack", "Food", 11, 640000, aditi, all);
  add(goa, "Scooter rental", "Transport", 10, 300000, rahul, [me, rahul, kabir]);
  add(goa, "Groceries", "Groceries", 10, 185000, kabir, [[me, 60000], [aditi, 45000], [rahul, 40000], [kabir, 40000]]);
  add(goa, "Kabir paid Me", "General", 3, 200000, kabir, [[me, 200000]], { is_payment: true, split_mode: "EXACT" });
  add(flat, "Wi-Fi", "Utilities", 92, 99900, me2, [me2, kabir2], { repeat: "MONTHLY" });
  return d;
}
