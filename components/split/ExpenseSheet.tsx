"use client";

import { Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { today } from "@/lib/dates";
import {
  CATEGORIES,
  checkExpense,
  formatMoney,
  minorToInput,
  percentWeights,
  shareWeights,
  splitByWeights,
  splitEqual,
  toMinor,
  type ExpenseInput,
  type SplitExpense,
  type SplitGroup,
  type SplitMode,
  type SplitRepeat,
} from "@/lib/split";
import { Sheet } from "../Sheet";
import { Button, Chip, cx, Field, Input, inputClass } from "../ui";
import { meIn, namer, type SplitStore } from "./useSplit";

const MODES: { id: SplitMode; label: string }[] = [
  { id: "EQUAL", label: "Equally" },
  { id: "EXACT", label: "Exact amounts" },
  { id: "PERCENT", label: "Percentages" },
  { id: "SHARES", label: "Shares" },
];
const REPEATS: { id: SplitRepeat; label: string }[] = [
  { id: "NONE", label: "Does not repeat" },
  { id: "WEEKLY", label: "Every week" },
  { id: "FORTNIGHTLY", label: "Every 2 weeks" },
  { id: "MONTHLY", label: "Every month" },
  { id: "YEARLY", label: "Every year" },
];

/** Add or edit a shared expense: who paid (one person or several) and how it is split. */
export function ExpenseSheet({ store, group, expense, onClose }: { store: SplitStore; group: SplitGroup; expense?: SplitExpense; onClose: () => void }) {
  const { data, run } = store;
  const cur = group.currency;
  const name = namer(data, group);
  const old = useMemo(() => (expense ? data.shares.filter((s) => s.expense_id === expense.id) : []), [data.shares, expense]);
  // Everyone still in the group, plus anyone who has left but is already part of this expense.
  const people = data.members.filter((m) => m.group_id === group.id && (!m.left_at || old.some((s) => s.member_id === m.id)));
  const me = meIn(data, group);
  // Someone who left cannot settle up, so their part of an old expense is fixed and it cannot be deleted.
  const left = data.members.filter((m) => m.left_at && old.some((s) => s.member_id === m.id));
  const fmtIn = (minor: number) => minorToInput(minor, cur);

  const [description, setDescription] = useState(expense?.description ?? "");
  const [amountText, setAmountText] = useState(expense ? fmtIn(expense.amount) : "");
  const [date, setDate] = useState(expense?.spent_on ?? today());
  const [category, setCategory] = useState(expense?.category ?? "General");
  const [notes, setNotes] = useState(expense?.notes ?? "");
  const [repeat, setRepeat] = useState<SplitRepeat>(expense?.repeat ?? "NONE");
  const payers = old.filter((s) => s.paid > 0);
  const [payer, setPayer] = useState<string>(payers.length > 1 ? "MULTI" : (payers[0]?.member_id ?? me?.id ?? people[0]?.id ?? ""));
  const [paidText, setPaidText] = useState<Record<string, string>>(Object.fromEntries(payers.map((s) => [s.member_id, fmtIn(s.paid)])));
  const [mode, setMode] = useState<SplitMode>(expense?.split_mode ?? "EQUAL");
  const [included, setIncluded] = useState<Set<string>>(new Set(expense ? old.filter((s) => s.owed > 0).map((s) => s.member_id) : people.filter((m) => !m.left_at).map((m) => m.id)));
  const [values, setValues] = useState<Record<string, string>>(() => {
    if (!expense) return {};
    if (expense.split_mode === "EXACT") return Object.fromEntries(old.map((s) => [s.member_id, s.owed ? fmtIn(s.owed) : ""]));
    return Object.fromEntries(old.filter((s) => s.input !== null).map((s) => [s.member_id, String(s.input)]));
  });
  const [saving, setSaving] = useState(false);

  const amount = toMinor(amountText, cur);

  // Who paid what, and who owes what, in minor units; plus a message while it does not add up.
  const calc = useMemo(() => {
    const paid = new Map<string, number>();
    const owed = new Map<string, number>();
    const inputs = new Map<string, number>();
    if (!amount) return { paid, owed, inputs, problem: "Enter the amount." };
    if (payer === "MULTI") {
      for (const p of people) {
        const v = paidText[p.id]?.trim() ? toMinor(paidText[p.id], cur) : 0;
        if (v === null) return { paid, owed, inputs, problem: `Check what ${name(p.id)} paid.` };
        if (v) paid.set(p.id, v);
      }
      const sum = [...paid.values()].reduce((a, b) => a + b, 0);
      if (sum !== amount) return { paid, owed, inputs, problem: `${formatMoney(Math.abs(amount - sum), cur)} ${sum < amount ? "of the total is not paid by anyone yet" : "more paid than the total"}.` };
    } else if (payer) paid.set(payer, amount);
    else return { paid, owed, inputs, problem: "Choose who paid." };

    const num = (id: string) => Number((values[id] ?? "").replace(/,/g, "") || 0);
    if (mode === "EQUAL") {
      const ids = people.filter((p) => included.has(p.id)).map((p) => p.id);
      if (!ids.length) return { paid, owed, inputs, problem: "Choose who it's for." };
      for (const [id, v] of splitEqual(amount, ids)) owed.set(id, v);
    } else if (mode === "EXACT") {
      for (const p of people) {
        const v = values[p.id]?.trim() ? toMinor(values[p.id], cur) : 0;
        if (v === null) return { paid, owed, inputs, problem: `Check the amount for ${name(p.id)}.` };
        if (v) owed.set(p.id, v);
      }
      const sum = [...owed.values()].reduce((a, b) => a + b, 0);
      if (sum !== amount) return { paid, owed, inputs, problem: `${formatMoney(Math.abs(amount - sum), cur)} ${sum < amount ? "left to assign" : "over the total"}.` };
    } else {
      const entries = people.map((p) => [p.id, num(p.id)] as [string, number]).filter(([, v]) => v !== 0);
      if (entries.some(([, v]) => !(v > 0 && v <= 1e6))) return { paid, owed, inputs, problem: "Use positive numbers only." };
      if (!entries.length) return { paid, owed, inputs, problem: mode === "PERCENT" ? "Enter percentages that add up to 100." : "Enter each person's shares." };
      const weights = mode === "PERCENT" ? percentWeights(entries) : shareWeights(entries);
      if (!weights) {
        const total = entries.reduce((a, [, v]) => a + v, 0);
        return { paid, owed, inputs, problem: `Percentages add up to ${Math.round(total * 100) / 100}%, not 100%.` };
      }
      for (const [id, v] of splitByWeights(amount, weights)) owed.set(id, v);
      for (const [id, v] of entries) inputs.set(id, v);
    }
    return { paid, owed, inputs, problem: null as string | null };
  }, [amount, payer, paidText, mode, included, values, people, cur, name]);

  const build = (): ExpenseInput => ({
    id: expense?.id ?? crypto.randomUUID(),
    group_id: group.id,
    description,
    category,
    spent_on: date,
    amount: amount ?? 0,
    is_payment: false,
    split_mode: mode,
    notes,
    repeat: expense?.repeat_of ? "NONE" : repeat,
    shares: people
      .filter((p) => calc.paid.has(p.id) || calc.owed.has(p.id))
      .map((p) => ({ member_id: p.id, paid: calc.paid.get(p.id) ?? 0, owed: calc.owed.get(p.id) ?? 0, input: calc.inputs.get(p.id) ?? null })),
  });
  const problem = calc.problem ?? checkExpense(build(), new Set(people.map((p) => p.id)));

  const save = async () => {
    if (problem) return;
    setSaving(true);
    const ok = await run((r) => r.saveExpense(build(), expense?.updated_at ?? null), expense ? "Expense saved" : "Expense added");
    setSaving(false);
    if (ok) onClose();
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={expense ? "Edit expense" : "Add expense"}
      footer={
        <div className="flex gap-2">
          {expense && !left.length && (
            <Button variant="danger" aria-label="Delete expense" onClick={() => void run((r) => r.deleteExpense(expense.id), "Expense deleted. Restore it from Activity.").then((ok) => ok && onClose())}>
              <Trash2 size={16} />
            </Button>
          )}
          <Button className="flex-1" disabled={!!problem || saving} onClick={() => void save()}>
            Save
          </Button>
        </div>
      }
    >
      <div className="space-y-4 px-5 pb-5">
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2">
            <Field label="Description">
              <Input value={description} maxLength={120} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Dinner" autoFocus={!expense} />
            </Field>
          </div>
          <Field label={`Amount (${cur})`}>
            <Input value={amountText} inputMode="decimal" onChange={(e) => setAmountText(e.target.value)} placeholder="0.00" />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Category">
            <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputClass}>
              {CATEGORIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
        </div>

        <Field label="Paid by">
          <select value={payer} onChange={(e) => setPayer(e.target.value)} className={inputClass}>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {name(p.id)}
              </option>
            ))}
            <option value="MULTI">More than one person</option>
          </select>
        </Field>
        {payer === "MULTI" && (
          <div className="space-y-2 rounded-xl bg-paper p-3">
            {people.map((p) => (
              <label key={p.id} className="flex items-center gap-3 text-sm">
                <span className="min-w-0 flex-1 truncate font-semibold">{name(p.id)} paid</span>
                <input value={paidText[p.id] ?? ""} inputMode="decimal" placeholder="0.00" aria-label={`Amount ${name(p.id)} paid`} onChange={(e) => setPaidText({ ...paidText, [p.id]: e.target.value })} className={inputClass.replace("w-full", "w-32") + " py-1.5 text-right"} />
              </label>
            ))}
          </div>
        )}

        <div>
          <span className="mb-1.5 block text-sm font-bold">Split</span>
          <div className="flex flex-wrap gap-1.5">
            {MODES.map((m) => (
              <Chip key={m.id} active={mode === m.id} onClick={() => setMode(m.id)}>
                {m.label}
              </Chip>
            ))}
          </div>
          <div className="mt-2 divide-y divide-line rounded-xl border border-line">
            {people.map((p) => (
              <div key={p.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                {mode === "EQUAL" ? (
                  <label className="flex flex-1 items-center gap-3">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-ink"
                      checked={included.has(p.id)}
                      onChange={(e) => {
                        const next = new Set(included);
                        if (e.target.checked) next.add(p.id);
                        else next.delete(p.id);
                        setIncluded(next);
                      }}
                    />
                    <span className="min-w-0 flex-1 truncate font-semibold">{name(p.id)}</span>
                  </label>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate font-semibold">{name(p.id)}</span>
                    <input
                      value={values[p.id] ?? ""}
                      inputMode="decimal"
                      placeholder={mode === "SHARES" ? "0" : mode === "PERCENT" ? "0 %" : "0.00"}
                      aria-label={`${mode === "EXACT" ? "Amount" : mode === "PERCENT" ? "Percentage" : "Shares"} for ${name(p.id)}`}
                      onChange={(e) => setValues({ ...values, [p.id]: e.target.value })}
                      className={inputClass.replace("w-full", "w-24") + " py-1.5 text-right"}
                    />
                  </>
                )}
                <span className={cx("w-24 shrink-0 text-right tabular-nums", calc.owed.get(p.id) ? "font-semibold" : "text-muted")}>{amount ? formatMoney(calc.owed.get(p.id) ?? 0, cur) : "—"}</span>
              </div>
            ))}
          </div>
          {problem && amountText && <p className="mt-2 text-sm font-semibold text-danger" role="status">{problem}</p>}
        </div>

        {!expense?.repeat_of && !left.length && (
          <Field label="Repeat" hint={repeat !== "NONE" ? "A copy is added on each date when anyone in the group opens it." : undefined}>
            <select value={repeat} onChange={(e) => setRepeat(e.target.value as SplitRepeat)} className={inputClass}>
              {REPEATS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Notes">
          <textarea value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} rows={2} className={inputClass} />
        </Field>
        {left.length > 0 && (
          <p className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-warn">
            {left.map((m) => m.name).join(", ")} left the group, so their part stays as it is and this expense cannot be deleted.
          </p>
        )}
        {expense && <p className="text-xs text-muted">Changes are visible to everyone in {group.name}.</p>}
      </div>
    </Sheet>
  );
}
