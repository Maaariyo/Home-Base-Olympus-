"use client";

import { ArrowLeft, Copy, Download, Link2, Pencil, Repeat, RotateCcw, Search, Share2, Trash2, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { fmtDate } from "@/lib/dates";
import { activity, formatMoney, groupCsv, netBalances, originalDebts, simplifyDebts, type GroupKind, type SplitExpense, type SplitGroup, type SplitMember } from "@/lib/split";
import { useStore } from "@/lib/store";
import { Fab, PageHeader } from "../AppShell";
import { Sheet } from "../Sheet";
import { Button, Card, Chip, cx, EmptyState, Field, IconButton, Input, SectionLabel, Toggle } from "../ui";
import { ExpenseSheet } from "./ExpenseSheet";
import { BalanceText, KINDS, myBalance } from "./GroupList";
import { SettleSheet } from "./SettleSheet";
import { meIn, namer, userNamer, type SplitStore } from "./useSplit";

const TABS = [
  { id: "expenses", label: "Expenses" },
  { id: "balances", label: "Balances" },
  { id: "people", label: "People" },
  { id: "activity", label: "Activity" },
] as const;
type Tab = (typeof TABS)[number]["id"];

type Open =
  | { kind: "expense"; expense?: SplitExpense }
  | { kind: "settle"; payment?: SplitExpense; from?: string; to?: string; amount?: number }
  | { kind: "name"; member?: SplitMember }
  | { kind: "group" }
  | null;

export function GroupView({ store, group, tab: tabIn }: { store: SplitStore; group: SplitGroup; tab: string | null }) {
  const router = useRouter();
  const { data } = store;
  const tab: Tab = TABS.some((t) => t.id === tabIn) ? (tabIn as Tab) : "expenses";
  const [open, setOpen] = useState<Open>(null);
  const me = meIn(data, group);
  const setTab = (t: Tab) => router.replace(`/split?g=${group.id}${t === "expenses" ? "" : `&tab=${t}`}`);
  const people = data.members.filter((m) => m.group_id === group.id && !m.left_at).length;

  return (
    <>
      <PageHeader title={group.name} sub={<BalanceText value={myBalance(data, group)} currency={group.currency} />}>
        <Link href="/split" aria-label="All groups" className="order-first inline-grid h-9 w-9 shrink-0 place-items-center rounded-full hover:bg-ink/5">
          <ArrowLeft size={20} />
        </Link>
      </PageHeader>
      <div className="mx-auto max-w-2xl space-y-4 px-4 py-4 md:px-8">
        {data.offlineSince && <p className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-warn">Offline: showing your last copy. Changes need a connection.</p>}
        <div className="flex gap-1.5 overflow-x-auto" role="tablist" aria-label="Group sections">
          {TABS.map((t) => (
            <Chip key={t.id} role="tab" aria-selected={tab === t.id} aria-pressed={undefined} active={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
              {t.id === "people" && <span className="text-xs opacity-80">{people}</span>}
            </Chip>
          ))}
        </div>
        {tab === "expenses" && <Expenses store={store} group={group} onOpen={setOpen} />}
        {tab === "balances" && <Balances store={store} group={group} onOpen={setOpen} />}
        {tab === "people" && <People store={store} group={group} onOpen={setOpen} />}
        {tab === "activity" && <Activity store={store} group={group} />}
      </div>
      {me && (
        <Fab
          label="Add"
          menu={[
            { label: "Add expense", run: () => setOpen({ kind: "expense" }) },
            { label: "Settle up", run: () => setOpen({ kind: "settle" }) },
          ]}
        />
      )}
      {open?.kind === "expense" && <ExpenseSheet store={store} group={group} expense={open.expense} onClose={() => setOpen(null)} />}
      {open?.kind === "settle" && <SettleSheet store={store} group={group} {...open} onClose={() => setOpen(null)} />}
      {open?.kind === "name" && <NameSheet store={store} group={group} member={open.member} onClose={() => setOpen(null)} />}
      {open?.kind === "group" && <GroupSheet store={store} group={group} onClose={() => setOpen(null)} />}
    </>
  );
}

const monthLabel = (ymd: string) => fmtDate(ymd, { month: "long", year: "numeric" });

function Expenses({ store, group, onOpen }: { store: SplitStore; group: SplitGroup; onOpen: (o: Open) => void }) {
  const { data } = store;
  const [query, setQuery] = useState("");
  const name = namer(data, group);
  const me = meIn(data, group);
  const q = query.trim().toLowerCase();
  const list = data.expenses
    .filter((e) => e.group_id === group.id && !e.deleted_at && (!q || e.description.toLowerCase().includes(q) || e.category.toLowerCase().includes(q) || e.notes.toLowerCase().includes(q)))
    .sort((a, b) => b.spent_on.localeCompare(a.spent_on) || b.created_at.localeCompare(a.created_at));
  const months = [...new Set(list.map((e) => e.spent_on.slice(0, 7)))];

  if (!q && !list.length)
    return <EmptyState icon={<Search />} title="No expenses yet" body="Add the first expense with the + button. Everyone in the group sees the same list." />;

  return (
    <div className="space-y-4">
      <label className="relative block">
        <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search expenses" aria-label="Search expenses" className="pl-9" />
      </label>
      {!list.length && <p className="text-center text-sm text-muted">Nothing matches “{query}”.</p>}
      {months.map((month) => (
        <section key={month}>
          <SectionLabel>{monthLabel(`${month}-01`)}</SectionLabel>
          <Card className="divide-y divide-line">
            {list
              .filter((e) => e.spent_on.startsWith(month))
              .map((e) => {
                const shares = data.shares.filter((s) => s.expense_id === e.id);
                const payers = shares.filter((s) => s.paid > 0);
                const mine = shares.find((s) => s.member_id === me?.id);
                const net = mine ? mine.paid - mine.owed : 0;
                const who = payers.length === 1 ? name(payers[0].member_id) : `${payers.length} people`;
                const receiver = shares.find((s) => s.owed > 0);
                return (
                  <button
                    key={e.id}
                    type="button"
                    onClick={() => onOpen(e.is_payment ? { kind: "settle", payment: e } : { kind: "expense", expense: e })}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-paper/60"
                  >
                    <span className="w-9 shrink-0 text-center text-xs font-bold text-muted uppercase">
                      {fmtDate(e.spent_on, { month: "short" })}
                      <span className="block text-lg leading-tight text-ink">{Number(e.spent_on.slice(8))}</span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 truncate font-bold">
                        {e.is_payment ? `${who} paid ${receiver ? name(receiver.member_id) : "someone"}` : e.description}
                        {(e.repeat !== "NONE" || e.repeat_of) && <Repeat size={13} aria-label="Repeats" className="shrink-0 text-muted" />}
                      </span>
                      <span className="block truncate text-xs text-muted">
                        {e.is_payment ? "Payment" : `${who} paid ${formatMoney(e.amount, group.currency)}`}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-xs">
                      {e.is_payment ? (
                        <span className="text-sm font-bold tabular-nums">{formatMoney(e.amount, group.currency)}</span>
                      ) : net ? (
                        <>
                          <span className={cx("block", net > 0 ? "text-ok" : "text-danger")}>{net > 0 ? "you lent" : "you borrowed"}</span>
                          <span className={cx("block text-sm font-bold tabular-nums", net > 0 ? "text-ok" : "text-danger")}>{formatMoney(Math.abs(net), group.currency)}</span>
                        </>
                      ) : (
                        <span className="text-muted">{mine ? "settled" : "not involved"}</span>
                      )}
                    </span>
                  </button>
                );
              })}
          </Card>
        </section>
      ))}
    </div>
  );
}

function Balances({ store, group, onOpen }: { store: SplitStore; group: SplitGroup; onOpen: (o: Open) => void }) {
  const { data, run } = store;
  const name = namer(data, group);
  const me = meIn(data, group);
  const live = data.expenses.filter((e) => e.group_id === group.id && !e.deleted_at);
  const ids = new Set(live.map((e) => e.id));
  const shares = data.shares.filter((s) => ids.has(s.expense_id));
  const net = netBalances(live, shares);
  const debts = group.simplify ? simplifyDebts(net) : originalDebts(live, shares);
  const members = data.members.filter((m) => m.group_id === group.id && (!m.left_at || net.get(m.id)));

  const exportCsv = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([groupCsv(group, data.members, data.expenses, data.shares)], { type: "text/csv" }));
    a.download = `${group.name.replace(/[^\w -]/g, "").trim() || "group"}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="space-y-5">
      <section>
        <SectionLabel>Suggested payments</SectionLabel>
        {debts.length ? (
          <Card className="divide-y divide-line">
            {debts.map((d) => (
              <div key={`${d.from}-${d.to}`} className="flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1 text-sm">
                  <b>{name(d.from)}</b> {d.from === me?.id ? "owe" : "owes"} <b>{name(d.to)}</b>
                  <span className="block text-base font-extrabold tabular-nums">{formatMoney(d.amount, group.currency)}</span>
                </span>
                {me && (
                  <Button variant="secondary" onClick={() => onOpen({ kind: "settle", from: d.from, to: d.to, amount: d.amount })}>
                    Record payment
                  </Button>
                )}
              </div>
            ))}
          </Card>
        ) : (
          <Card className="px-4 py-6 text-center text-sm text-muted">Everyone is settled up.</Card>
        )}
        {me && (
          <Card className="mt-3 px-4 py-1">
            <Toggle
              label="Simplify debts"
              hint="Fewest payments overall. Someone may end up paying a person they never shared with; totals stay the same."
              checked={group.simplify}
              onChange={(v) => void run((r) => r.updateGroup(group.id, { name: group.name, kind: group.kind, simplify: v }))}
            />
          </Card>
        )}
      </section>
      <section>
        <SectionLabel>Balances</SectionLabel>
        <Card className="divide-y divide-line">
          {members.map((m) => {
            const v = net.get(m.id) ?? 0;
            return (
              <div key={m.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span className="truncate font-semibold">
                  {name(m.id)}
                  {m.left_at && <span className="ml-1 text-xs font-normal text-muted">(left)</span>}
                </span>
                <span className={cx("tabular-nums", v > 0 ? "font-semibold text-ok" : v < 0 ? "font-semibold text-danger" : "text-muted")}>
                  {v > 0 ? "gets back " : v < 0 ? "owes " : "settled"}
                  {v ? formatMoney(Math.abs(v), group.currency) : ""}
                </span>
              </div>
            );
          })}
        </Card>
      </section>
      <Button variant="secondary" onClick={exportCsv}>
        <Download size={16} /> Export as spreadsheet (CSV)
      </Button>
    </div>
  );
}

function People({ store, group, onOpen }: { store: SplitStore; group: SplitGroup; onOpen: (o: Open) => void }) {
  const { data, run } = store;
  const { repo, toast } = useStore();
  const router = useRouter();
  const me = meIn(data, group);
  const name = namer(data, group);
  const members = data.members.filter((m) => m.group_id === group.id);
  const current = members.filter((m) => !m.left_at);
  const former = members.filter((m) => m.left_at);
  const demo = repo.mode === "demo";
  const link = (m: SplitMember) => `${location.origin}/split?join=${m.invite_token}`;

  const copy = async (m: SplitMember) => {
    try {
      await navigator.clipboard.writeText(link(m));
      toast(`Invite link for ${m.name} copied`);
    } catch {
      prompt("Copy this link:", link(m));
    }
  };
  const share = (m: SplitMember) => {
    const text = `Join "${group.name}" on Home Base to split expenses: ${link(m)}`;
    if (navigator.share) void navigator.share({ text }).catch(() => undefined);
    else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
  };
  const remove = async (m: SplitMember) => {
    const mine = m.id === me?.id;
    if (!confirm(mine ? `Leave ${group.name}? You will no longer see it.` : `Remove ${m.name} from ${group.name}?`)) return;
    if (await run((r) => r.removeMember(m.id), mine ? "You left the group" : `${m.name} removed`)) if (mine) router.push("/split");
  };

  return (
    <div className="space-y-5">
      <section>
        <SectionLabel>In this group</SectionLabel>
        <Card className="divide-y divide-line">
          {current.map((m) => (
            <div key={m.id} className="px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold">{m.id === me?.id ? `${m.name} (you)` : m.name}</span>
                  <span className="block text-xs text-muted">{m.user_id ? "Joined" : "Not joined yet: you can still add expenses for them"}</span>
                </span>
                {/* People who joined choose their own name and leave by themselves. */}
                {me && (!m.user_id || m.id === me.id) && (
                  <>
                    <IconButton label={`Rename ${m.name}`} onClick={() => onOpen({ kind: "name", member: m })}>
                      <Pencil size={16} />
                    </IconButton>
                    <IconButton label={m.id === me.id ? "Leave group" : `Remove ${m.name}`} onClick={() => void remove(m)}>
                      <Trash2 size={16} />
                    </IconButton>
                  </>
                )}
              </div>
              {me && !m.user_id && m.invite_token && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {demo ? (
                    <span className="text-xs text-muted">Invite links work once the site is connected to Supabase.</span>
                  ) : (
                    <>
                      <Button variant="secondary" className="px-3 py-1.5" onClick={() => void copy(m)}>
                        <Copy size={14} /> Copy invite link
                      </Button>
                      <Button variant="secondary" className="px-3 py-1.5" onClick={() => share(m)}>
                        <Share2 size={14} /> Share
                      </Button>
                      <Button
                        variant="ghost"
                        className="px-3 py-1.5"
                        onClick={() => confirm(`Make a new link for ${m.name}? The old link stops working.`) && void run((r) => r.resetInvite(m.id), "New link made")}
                      >
                        <Link2 size={14} /> New link
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
        </Card>
        {me && (
          <Button variant="secondary" className="mt-3" onClick={() => onOpen({ kind: "name" })}>
            <UserPlus size={16} /> Add person
          </Button>
        )}
        {!demo && me && <p className="mt-2 text-xs text-muted">Anyone with a person&apos;s invite link can join as that person, see this group and add or change its expenses. Send each link only to that person. Each link works once.</p>}
      </section>
      {former.length > 0 && (
        <section>
          <SectionLabel>Left the group</SectionLabel>
          <Card className="divide-y divide-line">
            {former.map((m) => (
              <div key={m.id} className="px-4 py-3 text-sm text-muted">
                {name(m.id)}
              </div>
            ))}
          </Card>
        </section>
      )}
      {me && (
        <section className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => onOpen({ kind: "group" })}>
            Group settings
          </Button>
        </section>
      )}
    </div>
  );
}

function Activity({ store, group }: { store: SplitStore; group: SplitGroup }) {
  const { data, run } = store;
  const who = userNamer(data, group);
  const items = activity(data.expenses.filter((e) => e.group_id === group.id), 50);
  if (!items.length) return <EmptyState icon={<RotateCcw />} title="Nothing yet" body="Additions, edits and deletions show here." />;
  return (
    <Card className="divide-y divide-line">
      {items.map((i) => (
        <div key={`${i.expense.id}-${i.verb}-${i.at}`} className="flex items-center gap-3 px-4 py-3 text-sm">
          <span className="min-w-0 flex-1">
            <b>{who(i.who)}</b> {i.verb} <b>{i.expense.is_payment ? "a payment" : `“${i.expense.description}”`}</b> ({formatMoney(i.expense.amount, group.currency)})
            <span className="block text-xs text-muted">{new Date(i.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
          </span>
          {i.verb === "deleted" && i.expense.deleted_at && meIn(data, group) && (
            <Button variant="secondary" className="px-3 py-1.5" onClick={() => void run((r) => r.restoreExpense(i.expense.id), "Restored")}>
              Restore
            </Button>
          )}
        </div>
      ))}
    </Card>
  );
}

/** Add a person, or rename one. */
function NameSheet({ store, group, member, onClose }: { store: SplitStore; group: SplitGroup; member?: SplitMember; onClose: () => void }) {
  const [value, setValue] = useState(member?.name ?? "");
  const save = async () => {
    if (!value.trim()) return;
    const ok = await store.run((r) => (member ? r.renameMember(member.id, value) : r.addMember(group.id, value)), member ? "Renamed" : `${value.trim()} added`);
    if (ok) onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={member ? `Rename ${member.name}` : "Add person"}
      footer={
        <Button className="w-full" disabled={!value.trim()} onClick={() => void save()}>
          {member ? "Save" : "Add"}
        </Button>
      }
    >
      <div className="px-5 pb-5">
        <Field label="Name" hint={member ? "Everyone in the group sees this name." : "They get an invite link; until they join, you add expenses for them."}>
          <Input value={value} maxLength={60} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} autoFocus />
        </Field>
      </div>
    </Sheet>
  );
}

function GroupSheet({ store, group, onClose }: { store: SplitStore; group: SplitGroup; onClose: () => void }) {
  const { data, run } = store;
  const router = useRouter();
  const [name, setName] = useState(group.name);
  const [kind, setKind] = useState<GroupKind>(group.kind);
  const creator = group.created_by === data.me;
  const del = async () => {
    if (!confirm(`Delete ${group.name} and all its expenses for everyone? This cannot be undone.`)) return;
    if (await run((r) => r.deleteGroup(group.id), "Group deleted")) {
      onClose();
      router.push("/split");
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Group settings"
      footer={
        <div className="flex gap-2">
          {creator && (
            <Button variant="danger" onClick={() => void del()}>
              Delete group
            </Button>
          )}
          <Button className="flex-1" disabled={!name.trim()} onClick={() => void run((r) => r.updateGroup(group.id, { name, kind, simplify: group.simplify }), "Group saved").then((ok) => ok && onClose())}>
            Save
          </Button>
        </div>
      }
    >
      <div className="space-y-4 px-5 pb-5">
        <Field label="Group name">
          <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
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
        <p className="text-xs text-muted">
          Currency: {group.currency}.{creator ? " You can delete the group once everyone else who joined has left it (each leaves at a zero balance)." : ""}
        </p>
      </div>
    </Sheet>
  );
}
