"use client";

import { Trash2 } from "lucide-react";
import { useState } from "react";
import { today } from "@/lib/dates";
import { minorToInput, toMinor, type SplitExpense, type SplitGroup } from "@/lib/split";
import { Sheet } from "../Sheet";
import { Button, Field, Input, inputClass } from "../ui";
import { meIn, namer, type SplitStore } from "./useSplit";

/** Record (or edit) a payment from one person to another. It is stored as an expense the receiver "owes" in full. */
export function SettleSheet({
  store,
  group,
  payment,
  from: fromIn,
  to: toIn,
  amount: amountIn,
  onClose,
}: {
  store: SplitStore;
  group: SplitGroup;
  payment?: SplitExpense;
  from?: string;
  to?: string;
  amount?: number;
  onClose: () => void;
}) {
  const { data, run } = store;
  const name = namer(data, group);
  const old = payment ? data.shares.filter((s) => s.expense_id === payment.id) : [];
  const people = data.members.filter((m) => m.group_id === group.id && (!m.left_at || old.some((s) => s.member_id === m.id)));
  const me = meIn(data, group);
  const [from, setFrom] = useState(old.find((s) => s.paid > 0)?.member_id ?? fromIn ?? me?.id ?? "");
  const [to, setTo] = useState(old.find((s) => s.owed > 0)?.member_id ?? toIn ?? people.find((p) => p.id !== (fromIn ?? me?.id))?.id ?? "");
  const [amountText, setAmountText] = useState(payment ? minorToInput(payment.amount, group.currency) : amountIn ? minorToInput(amountIn, group.currency) : "");
  const [date, setDate] = useState(payment?.spent_on ?? today());
  const [saving, setSaving] = useState(false);
  const amount = toMinor(amountText, group.currency);
  const realName = (id: string) => people.find((p) => p.id === id)?.name ?? "Someone";
  const problem = !amount ? "Enter the amount." : from === to ? "Choose two different people." : !from || !to ? "Choose who paid whom." : null;

  const save = async () => {
    if (problem || !amount) return;
    setSaving(true);
    const ok = await run(
      (r) =>
        r.saveExpense(
          {
            id: payment?.id ?? crypto.randomUUID(),
            group_id: group.id,
            // Stored with real names: everyone in the group sees it.
            description: `${realName(from)} paid ${realName(to)}`,
            category: "General",
            spent_on: date,
            amount,
            is_payment: true,
            split_mode: "EXACT",
            notes: "",
            repeat: "NONE",
            shares: [
              { member_id: from, paid: amount, owed: 0, input: null },
              { member_id: to, paid: 0, owed: amount, input: null },
            ],
          },
          payment?.updated_at ?? null,
        ),
      payment ? "Payment saved" : "Payment recorded",
    );
    setSaving(false);
    if (ok) onClose();
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={payment ? "Edit payment" : "Settle up"}
      footer={
        <div className="flex gap-2">
          {payment && !people.some((p) => p.left_at) && (
            <Button variant="danger" aria-label="Delete payment" onClick={() => void run((r) => r.deleteExpense(payment.id), "Payment deleted. Restore it from Activity.").then((ok) => ok && onClose())}>
              <Trash2 size={16} />
            </Button>
          )}
          <Button className="flex-1" disabled={!!problem || saving} onClick={() => void save()}>
            {payment ? "Save" : "Record payment"}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 px-5 pb-5">
        <p className="text-sm text-muted">Record money paid outside the app (cash, UPI, bank transfer). Nothing is sent from here.</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Who paid">
            <select value={from} onChange={(e) => setFrom(e.target.value)} className={inputClass}>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {name(p.id)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="To">
            <select value={to} onChange={(e) => setTo(e.target.value)} className={inputClass}>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {name(p.id)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Amount (${group.currency})`}>
            <Input value={amountText} inputMode="decimal" onChange={(e) => setAmountText(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        {problem && amountText && (
          <p className="text-sm font-semibold text-danger" role="status">
            {problem}
          </p>
        )}
      </div>
    </Sheet>
  );
}
