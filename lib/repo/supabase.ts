import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cleanSettings } from "../backup";
import { today } from "../dates";
import { lastCopy, PENDING_JOIN, repeatDates, type ExpenseInput, type GroupKind, type SplitData, type SplitExpense, type SplitGroup, type SplitMember, type SplitShare } from "../split";
import { NO_OWNER, type PlannedNotification } from "../reminders";
import { TABLES, type Data, type Settings, type TableName, type Tables } from "../types";
import { ConflictError, OfflineError, type AuthState, type NewRow, type Repo } from "./types";

type Res<T> = { data: T | null; error: { message: string; code?: string } | null };

const CACHE_PREFIX = "home-base-cache:";
const unreachable = (message: string) => (typeof navigator !== "undefined" && !navigator.onLine) || /failed to fetch|networkerror|load failed|network request failed/i.test(message);

function check<T>(res: Res<T>): T {
  if (res.error) {
    if (res.error.code === "23505" || res.error.code === "40001") throw new ConflictError(); // another device got there first
    if (unreachable(res.error.message)) throw new OfflineError();
    throw new Error(res.error.message);
  }
  return res.data as T;
}

/** Plain-English versions of the Supabase Auth errors people actually hit. */
function authMessage(e: { message: string; code?: string }): string {
  if (e.code === "signup_disabled" || /signups? not allowed/i.test(e.message)) return "New sign-ups are closed on this site.";
  if (e.code === "over_email_send_rate_limit" || /rate limit/i.test(e.message)) return "Too many emails sent. Try again in an hour.";
  if (/not authori[sz]ed/i.test(e.message)) return "This site can't email that address yet. Its owner needs to set up custom email (README, step 2).";
  if (e.message === "Invalid login credentials") return "Wrong email or password";
  return e.message;
}

/** Hosted mode. Every table is private to its owner through Row Level Security (supabase/schema.sql). */
export class SupabaseRepo implements Repo {
  readonly mode = "supabase" as const;
  private sb: SupabaseClient;
  private url: string;
  private lastSync = "";
  private recovery = false;
  private pendingRecovery: { access_token: string; refresh_token: string } | null = null;
  private linkError: string | null = null;
  private cleanUrl = false;

  constructor(url: string, anonKey: string) {
    // Sessions in the address bar are only accepted from a password-reset link (type=recovery). The client's
    // own URL detection is off: it would sign anyone into whatever account a crafted link names.
    if (typeof window !== "undefined") {
      const p = new URLSearchParams(window.location.hash.slice(1) || window.location.search.slice(1));
      const access_token = p.get("access_token");
      const refresh_token = p.get("refresh_token");
      if (p.get("type") === "recovery" && access_token && refresh_token) this.pendingRecovery = { access_token, refresh_token };
      // Fixed wording: never echo text from the link itself.
      if (p.get("error") || p.get("error_code")) {
        this.linkError = p.get("error_code") === "otp_expired" ? "That email link has expired or was already used. Request a new one." : "That link didn't work. Request a new one.";
      }
      this.cleanUrl = !!(access_token || this.linkError);
    }
    this.url = url;
    this.sb = createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
  }

  /** Every row of a table, in pages: the API returns at most 1000 rows per request and says nothing about the rest. */
  private async all<T>(table: string, columns = "*", order: string[] = ["id"]): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += 1000) {
      let q = this.sb.from(table).select(columns);
      for (const o of order) q = q.order(o);
      const page = check(await q.range(from, from + 999)) as T[];
      out.push(...page);
      if (page.length < 1000) return out;
    }
  }

  private async userId() {
    const { data } = await this.sb.auth.getSession();
    const id = data.session?.user.id;
    if (!id) throw new Error("Not signed in");
    return id;
  }

  async getAuth(): Promise<AuthState> {
    if (this.cleanUrl) {
      // Take the tokens out of the address bar (history, screenshots). After an await, so it runs once the
      // Next.js router has written its own initial history entry, which still contains them; its state is kept.
      await Promise.resolve();
      this.cleanUrl = false;
      history.replaceState(history.state, "", window.location.pathname); // query and hash both carry link data
    }
    if (this.pendingRecovery) {
      const tokens = this.pendingRecovery;
      this.pendingRecovery = null;
      // Never let a link replace a session that is already open: a crafted "reset" link could otherwise
      // switch someone into another account without noticing.
      if ((await this.sb.auth.getSession()).data.session) {
        this.linkError = "You're already signed in. To use a password reset link, sign out first, then open the link again.";
        return this.getAuth();
      }
      // Set first: setSession fires SIGNED_IN, which re-reads auth before this call returns.
      this.recovery = true;
      const { error } = await this.sb.auth.setSession(tokens);
      if (error) {
        this.recovery = false;
        this.linkError = "That email link has expired or was already used. Request a new one.";
      }
    }
    const { data } = await this.sb.auth.getSession();
    const email = data.session?.user.email;
    if (!email) return this.linkError ? { kind: "signed-out", notice: this.linkError } : { kind: "signed-out" };
    if (this.linkError && !this.recovery) {
      // A link could not be used while signed in: say so once, then carry on as normal.
      const notice = this.linkError;
      this.linkError = null;
      return { kind: "signed-in", email, notice };
    }
    return this.recovery ? { kind: "recovery", email } : { kind: "signed-in", email };
  }

  async signIn(email: string, password: string) {
    const { error } = await this.sb.auth.signInWithPassword({ email: email.trim(), password });
    if (error) throw new Error(authMessage(error));
  }

  async signUp(email: string, password: string) {
    const { data, error } = await this.sb.auth.signUp({ email: email.trim(), password });
    if (error) throw new Error(authMessage(error));
    return data.session ? ("signed-in" as const) : ("check-email" as const);
  }

  async signOut() {
    this.recovery = false;
    // This device must stop receiving this account's reminders, or the next person to use it would see them.
    try {
      const sub = await (await navigator.serviceWorker?.getRegistration())?.pushManager.getSubscription();
      if (sub) {
        await this.sb.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
        await sub.unsubscribe();
      }
    } catch {
      /* sign out regardless */
    }
    // The offline copy is personal data: never leave it behind on a shared computer.
    for (const k of Object.keys(localStorage)) if (k.startsWith(CACHE_PREFIX) || k === PENDING_JOIN) localStorage.removeItem(k);
    // Signing out everywhere needs the server; offline, at least sign out on this device.
    const { error } = await this.sb.auth.signOut();
    if (error) await this.sb.auth.signOut({ scope: "local" });
  }

  async requestPasswordReset(email: string) {
    // The link returns to this site; Supabase allows it when it matches Site URL or a listed Redirect URL.
    const { error } = await this.sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/` });
    // "Not authorized" only happens for existing accounts outside the Supabase team: reporting it would
    // reveal that the account exists, so it gets the same answer as an unknown email.
    if (error && !/not authori[sz]ed/i.test(error.message)) throw new Error(authMessage(error));
  }

  async updatePassword(password: string) {
    // Leave recovery mode first: the USER_UPDATED event re-reads auth before updateUser returns.
    this.recovery = false;
    const { error } = await this.sb.auth.updateUser({ password });
    if (error) {
      this.recovery = true;
      throw new Error(authMessage(error));
    }
  }

  onAuthChange(cb: () => void) {
    const { data } = this.sb.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") cb();
    });
    return () => data.subscription.unsubscribe();
  }

  /** Loads everything; with no connection, falls back to the copy saved at the last successful load. */
  async load(): Promise<Data> {
    const key = CACHE_PREFIX + (await this.userId());
    try {
      const [settings, ...rows] = await Promise.all([this.sb.from("settings").select("data").maybeSingle(), ...TABLES.map((t) => this.all(t))]);
      const out = { settings: cleanSettings((check(settings) as { data: Settings } | null)?.data) } as Data;
      TABLES.forEach((t, i) => ((out[t] as unknown[]) = rows[i]));
      try {
        localStorage.setItem(key, JSON.stringify({ at: new Date().toISOString(), data: out }));
      } catch {
        /* storage full or blocked: offline copy is a convenience */
      }
      return out;
    } catch (e) {
      const saved = e instanceof OfflineError ? localStorage.getItem(key) : null;
      if (!saved) throw e;
      const { at, data } = JSON.parse(saved) as { at: string; data: Data };
      for (const t of TABLES) (data[t] as unknown[]) ??= [];
      return { ...data, settings: cleanSettings(data.settings), offlineSince: at };
    }
  }

  async insert<T extends TableName>(table: T, row: NewRow<T>) {
    check(await this.sb.from(table).insert(row));
  }

  async update<T extends TableName>(table: T, seen: Tables[T], patch: Partial<Tables[T]>) {
    const { id: _id, created_at: _c, updated_at: _u, ...fields } = patch as Record<string, unknown>; // the database sets updated_at
    const rows = check(
      await this.sb.from(table).update(fields).eq("id", seen.id).eq("updated_at", seen.updated_at).select("id"),
    ) as unknown[];
    if (rows.length === 0) throw new ConflictError();
  }

  async remove(table: TableName, id: string) {
    check(await this.sb.from(table).delete().eq("id", id));
  }

  async saveSettings(data: Settings) {
    check(await this.sb.from("settings").upsert({ user_id: await this.userId(), data }, { onConflict: "user_id" }));
  }

  /**
   * Import (rows already checked and given fresh ids by prepareImport). New rows go in first and the old
   * ones are removed only once everything saved, so a failure part-way never leaves the account empty.
   * Terms cascade to subjects and everything under them; tasks and events stand alone.
   */
  async replaceAll(data: Data) {
    const user_id = await this.userId();
    const roots = ["terms", "tasks", "events"] as const;
    const ids = async (t: (typeof roots)[number]) => (await this.all<{ id: string }>(t, "id")).map((r) => r.id);
    const old = { terms: await ids("terms"), tasks: await ids("tasks"), events: await ids("events") };
    // Ids travel in the URL: 100 per request keeps it well under server limits.
    const remove = async (t: (typeof roots)[number], list: string[]) => {
      for (let i = 0; i < list.length; i += 100) check(await this.sb.from(t).delete().in("id", list.slice(i, i + 100)));
    };
    try {
      for (const t of TABLES) {
        const rows = (data[t] ?? []).map((r) => ({ ...r, user_id }));
        for (let i = 0; i < rows.length; i += 500) check(await this.sb.from(t).insert(rows.slice(i, i + 500)));
      }
    } catch (e) {
      // Undo the half-finished import; the account keeps its previous data.
      for (const t of roots) await remove(t, (data[t] ?? []).map((r) => r.id)).catch(() => {});
      throw e;
    }
    for (const t of roots) await remove(t, old[t]);
    await this.saveSettings(cleanSettings(data.settings));
  }

  async syncNotifications(list: PlannedNotification[]) {
    const cutoff = new Date(Date.now() + 60_000).toISOString(); // leave the next minute to the sender
    // The server caps planned reminders at 3000 per account; keep the soonest 2000 (the list is time-ordered).
    // Later ones are planned on a later visit, as time moves on.
    const rows = list.filter((n) => n.fire_at > cutoff).slice(0, 2000);
    const signature = JSON.stringify(rows);
    if (signature === this.lastSync) return;
    const user_id = await this.userId();
    check(await this.sb.from("notifications").delete().eq("source", "plan").is("sent_at", null).gt("fire_at", cutoff));
    const payload = rows.map((n) => ({ ...n, user_id, source: "plan" }));
    // In chunks: if one fails, the reminders already saved still fire.
    for (let i = 0; i < payload.length; i += 500) {
      check(await this.sb.from("notifications").upsert(payload.slice(i, i + 500), { onConflict: "user_id,key", ignoreDuplicates: true }));
    }
    this.lastSync = signature;
  }

  async loadSplit(): Promise<SplitData> {
    const me = await this.userId();
    const key = `${CACHE_PREFIX}split:${me}`;
    try {
      const read = () =>
        Promise.all([
          this.all<SplitGroup>("split_groups"),
          this.all<SplitMember>("split_members"),
          this.all<SplitExpense>("split_expenses"),
          this.all<SplitShare>("split_shares", "*", ["expense_id", "member_id"]),
        ]);
      let [groups, members, expenses, shares] = await read();
      // Any member's visit makes repeat copies that are due. Ask only for groups that have one
      // (usually none), then read again. The server decides by its own date and skips what exists.
      const due = new Set(
        expenses.filter((t) => t.repeat !== "NONE" && !t.repeat_of && !t.deleted_at && repeatDates(t.spent_on, t.repeat, today(), 1, lastCopy(expenses, t)).length).map((t) => t.group_id),
      );
      if (due.size) {
        const made = await Promise.all([...due].map(async (id) => ((await this.sb.rpc("split_generate_repeats", { p_group: id })).data as number | null) ?? 0));
        if (made.some((n) => n > 0)) [groups, members, expenses, shares] = await read();
      }
      const out: SplitData = { me, groups, members, expenses: expenses.map((e) => ({ ...e, amount: Number(e.amount) })), shares: shares.map((s) => ({ ...s, paid: Number(s.paid), owed: Number(s.owed), input: s.input === null ? null : Number(s.input) })) };
      try {
        localStorage.setItem(key, JSON.stringify({ at: new Date().toISOString(), data: out }));
      } catch {
        /* the offline copy is a convenience */
      }
      return out;
    } catch (e) {
      const saved = e instanceof OfflineError ? localStorage.getItem(key) : null;
      if (!saved) throw e;
      const { at, data } = JSON.parse(saved) as { at: string; data: SplitData };
      return { ...data, offlineSince: at };
    }
  }

  async createGroup(g: { name: string; kind: GroupKind; currency: string; myName: string; people: string[] }) {
    return check(await this.sb.rpc("split_create_group", { p_name: g.name, p_kind: g.kind, p_currency: g.currency, p_my_name: g.myName, p_people: g.people })) as string;
  }
  async updateGroup(id: string, g: { name: string; kind: GroupKind; simplify: boolean }) {
    check(await this.sb.rpc("split_update_group", { p_group: id, p_name: g.name, p_kind: g.kind, p_simplify: g.simplify }));
  }
  async addMember(groupId: string, name: string) {
    check(await this.sb.rpc("split_add_member", { p_group: groupId, p_name: name }));
  }
  async renameMember(memberId: string, name: string) {
    check(await this.sb.rpc("split_rename_member", { p_member: memberId, p_name: name }));
  }
  async resetInvite(memberId: string) {
    check(await this.sb.rpc("split_reset_invite", { p_member: memberId }));
  }
  async removeMember(memberId: string) {
    check(await this.sb.rpc("split_remove_member", { p_member: memberId }));
  }
  async inviteInfo(token: string) {
    const rows = check(await this.sb.rpc("split_invite_info", { p_token: token })) as { group_name: string; member_name: string }[];
    return rows[0] ?? null;
  }
  async joinGroup(token: string) {
    return check(await this.sb.rpc("split_join", { p_token: token })) as string;
  }
  async saveExpense(e: ExpenseInput, seen: string | null) {
    const { shares, ...expense } = e;
    check(await this.sb.rpc("split_save_expense", { p_expense: expense, p_shares: shares, p_seen: seen }));
  }
  async deleteExpense(id: string) {
    check(await this.sb.rpc("split_delete_expense", { p_id: id }));
  }
  async restoreExpense(id: string) {
    check(await this.sb.rpc("split_restore_expense", { p_id: id }));
  }
  async deleteGroup(id: string) {
    check(await this.sb.rpc("split_delete_group", { p_group: id }));
  }

  async sendTestReminder() {
    const user_id = await this.userId();
    // source "snooze" so the next reminder re-plan does not delete it before the sender runs.
    check(
      await this.sb.from("notifications").insert({
        user_id,
        key: `test:${Date.now()}`,
        fire_at: new Date().toISOString(),
        kind: "DIGEST",
        owner_id: NO_OWNER,
        title: "Test reminder",
        body: "Reminders reach this device. You can turn them off in Settings.",
        url: "/settings",
        source: "snooze",
      }),
    );
  }

  async calendarFeed(reset: boolean) {
    const user_id = await this.userId();
    const time_zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (reset) check(await this.sb.from("calendar_feeds").delete().eq("user_id", user_id));
    // Upsert keeps the existing token and refreshes the time zone the feed uses for class times.
    const row = check(
      await this.sb.from("calendar_feeds").upsert({ user_id, time_zone }, { onConflict: "user_id" }).select("token").single(),
    ) as { token: string };
    return `${this.url}/functions/v1/calendar?token=${row.token}`;
  }

  async savePushSubscription(sub: PushSubscriptionJSON) {
    const user_id = await this.userId();
    check(
      await this.sb
        .from("push_subscriptions")
        .upsert({ user_id, endpoint: sub.endpoint, p256dh: sub.keys?.p256dh, auth: sub.keys?.auth }, { onConflict: "endpoint" }),
    );
  }
}
