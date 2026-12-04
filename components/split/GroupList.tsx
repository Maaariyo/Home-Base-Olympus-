"use client";

import { ChevronRight, Heart, Home, Plane, Users, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PageHeader, Fab } from "../AppShell";
import { Sheet } from "../Sheet";
import { Button, Card, Chip, cx, EmptyState, Field, Input, inputClass, SectionLabel } from "../ui";
import { CURRENCIES, formatMoney, netBalances, type GroupKind, type SplitData, type SplitGroup } from "@/lib/split";
import { meIn, type SplitStore } from "./useSplit";

export const KINDS: { id: GroupKind; label: string; Icon: typeof Plane }[] = [
  { id: "TRIP", label: "Trip", Icon: Plane },
  { id: "HOME", label: "Home", Icon: Home },
  { id: "COUPLE", label: "Couple", Icon: Heart },
  { id: "OTHER", label: "Other", Icon: Users },
];

/** My net balance in a group: positive means I am owed. */
export function myBalance(data: SplitData, group: SplitGroup) {
  const me = meIn(data, group);
  if (!me) return 0;
  const ids = new Set(data.expenses.filter((e) => e.group_id === group.id).map((e) => e.id));
  return netBalances(
    data.expenses.filter((e) => ids.has(e.id)),
    data.shares.filter((s) => ids.has(s.expense_id)),
  ).get(me.id) ?? 0;
}

export function BalanceText({ value, currency, className }: { value: number; currency: string; className?: string }) {
  if (!value) return <span className={cx("text-muted", className)}>Settled up</span>;
  return (
    <span className={cx("font-semibold", value > 0 ? "text-ok" : "text-danger", className)}>
      {value > 0 ? "You are owed " : "You owe "}
      {formatMoney(Math.abs(value), currency)}
    </span>
  );
}

export function GroupList({ store }: { store: SplitStore }) {
  const { data } = store;
  const [creating, setCreating] = useState(false);
  const balances = data.groups.map((g) => ({ group: g, value: myBalance(data, g) }));
  // Totals per currency: groups in different currencies are never added together.
  const totals = new Map<string, { owed: number; owe: number }>();
  for (const { group, value } of balances) {
    const t = totals.get(group.currency) ?? { owed: 0, owe: 0 };
    if (value > 0) t.owed += value;
    else t.owe -= value;
    totals.set(group.currency, t);
  }

  return (
    <>
      <PageHeader title="Split" sub="Shared expenses with friends" />
      <div className="mx-auto max-w-2xl space-y-5 px-4 py-5 md:px-8">
        {data.offlineSince && <p className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-warn">Offline: showing your last copy. Changes need a connection.</p>}
        {totals.size > 0 && (
          <div className="grid grid-cols-2 gap-3">
            <Card className="p-4">
              <SectionLabel className="mb-1">You are owed</SectionLabel>
              {[...totals].map(([cur, t]) => (
                <div key={cur} className="text-lg font-extrabold text-ok tabular-nums">
                  {formatMoney(t.owed, cur)}
                </div>
              ))}
            </Card>
            <Card className="p-4">
              <SectionLabel className="mb-1">You owe</SectionLabel>
              {[...totals].map(([cur, t]) => (
                <div key={cur} className="text-lg font-extrabold text-danger tabular-nums">
                  {formatMoney(t.owe, cur)}
                </div>
              ))}
            </Card>
          </div>
        )}

        {data.groups.length ? (
          <Card className="divide-y divide-line">
            {balances
              .sort((a, b) => a.group.name.localeCompare(b.group.name))
              .map(({ group, value }) => {
                const Icon = KINDS.find((k) => k.id === group.kind)?.Icon ?? Users;
                const people = data.members.filter((m) => m.group_id === group.id && !m.left_at).length;
                return (
                  <Link key={group.id} href={`/split?g=${group.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-paper/60">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-paper">
                      <Icon size={19} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-bold">{group.name}</span>
                      <span className="block text-xs text-muted">
                        {people} {people === 1 ? "person" : "people"} · {group.currency}
                      </span>
                    </span>
                    <BalanceText value={value} currency={group.currency} className="text-right text-sm" />
                    <ChevronRight size={18} className="shrink-0 text-muted" />
                  </Link>
                );
              })}
          </Card>
        ) : (
          <EmptyState
            icon={<Wallet />}
            title="No groups yet"
            body="Make a group for a trip, your flat or anything you share, add expenses, and see who owes whom."
            action={<Button onClick={() => setCreating(true)}>New group</Button>}
          />
        )}
      </div>
      <Fab label="New group" onClick={() => setCreating(true)} />
      {creating && <NewGroupSheet store={store} onClose={() => setCreating(false)} />}
    </>
  );
}

function NewGroupSheet({ store, onClose }: { store: SplitStore; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<GroupKind>("TRIP");
  const [currency, setCurrency] = useState("INR");
  const [myName, setMyName] = useState("");
  const [people, setPeople] = useState<string[]>(["", ""]);
  const [saving, setSaving] = useState(false);
  const names = people.map((p) => p.trim()).filter(Boolean);
  const problem = !name.trim() ? "Name the group." : !myName.trim() ? "Add your name, as the group will see it." : names.length > 49 ? "A group can have up to 50 people." : null;

  const save = async () => {
    if (problem) return;
    setSaving(true);
    let id = "";
    const ok = await store.run(async (r) => {
      id = await r.createGroup({ name, kind, currency, myName, people: names });
    }, "Group created");
    setSaving(false);
    if (ok) {
      onClose();
      router.push(`/split?g=${id}&tab=people`);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title="New group"
      footer={
        <Button className="w-full" disabled={!!problem || saving} onClick={() => void save()}>
          Create group
        </Button>
      }
    >
      <div className="space-y-4 px-5 pb-5">
        <Field label="Group name">
          <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Goa trip" autoFocus />
        </Field>
        <div>
          <span className="mb-1.5 block text-sm font-bold">Type</span>
          <div className="flex flex-wrap gap-1.5">
            {KINDS.map((k) => (
              <Chip key={k.id} active={kind === k.id} onClick={() => setKind(k.id)}>
                <k.Icon size={15} /> {k.label}
              </Chip>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Your name in the group">
            <Input value={myName} maxLength={60} onChange={(e) => setMyName(e.target.value)} placeholder="e.g. Priya" />
          </Field>
          <Field label="Currency" hint="Cannot be changed later.">
            <select value={currency} onChange={(e) => setCurrency(e.target.value)} className={inputClass}>
              {CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
        </div>
        <div>
          <span className="mb-1.5 block text-sm font-bold">People</span>
          <div className="space-y-2">
            {people.map((p, i) => (
              <Input key={i} value={p} maxLength={60} aria-label={`Person ${i + 1}`} placeholder="Name" onChange={(e) => setPeople(people.map((x, j) => (j === i ? e.target.value : x)))} />
            ))}
          </div>
          <button type="button" className="mt-2 text-sm font-semibold text-accent underline" onClick={() => setPeople([...people, ""])}>
            Add another person
          </button>
          <p className="mt-1 text-xs text-muted">Each person gets an invite link after the group is made. They can use the group without joining; you add expenses for them.</p>
        </div>
        {problem && name && <p className="text-sm font-semibold text-danger">{problem}</p>}
      </div>
    </Sheet>
  );
}
