"use client";

import { useCallback, useEffect, useState } from "react";
import { ConflictError, type Repo } from "@/lib/repo";
import type { SplitData, SplitGroup, SplitMember } from "@/lib/split";
import { useStore } from "@/lib/store";

/** Shared-expense data for the Split section: loaded on open, reloaded when the tab comes back. */
export function useSplit() {
  const { repo, toast } = useStore();
  const [data, setData] = useState<SplitData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setData(await repo.loadSplit());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [repo]);

  useEffect(() => {
    void refresh();
    // Other people change shared groups: reload whenever this tab becomes visible again.
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  /** Runs a change, reloads, and shows failures as a toast. */
  const run = useCallback(
    async (fn: (r: Repo) => Promise<unknown>, success?: string) => {
      try {
        await fn(repo);
        await refresh();
        if (success) toast(success);
        return true;
      } catch (e) {
        if (e instanceof ConflictError) await refresh();
        toast(e instanceof Error ? e.message : String(e), "error");
        return false;
      }
    },
    [repo, refresh, toast],
  );

  return { data, error, refresh, run, repo };
}

export type SplitStore = ReturnType<typeof useSplit> & { data: SplitData };

/** This account's place in a group. */
export const meIn = (data: SplitData, group: SplitGroup): SplitMember | undefined =>
  data.members.find((m) => m.group_id === group.id && m.user_id === data.me && !m.left_at);

/** Name for a member id, "You" for this account. */
export function namer(data: SplitData, group: SplitGroup) {
  const me = meIn(data, group);
  const names = new Map(data.members.filter((m) => m.group_id === group.id).map((m) => [m.id, m.name]));
  return (id: string) => (id === me?.id ? "You" : (names.get(id) ?? "Someone"));
}

/** Name for a user id (who added or changed something). */
export function userNamer(data: SplitData, group: SplitGroup) {
  const rows = data.members.filter((m) => m.group_id === group.id && m.user_id).sort((a, b) => Number(!a.left_at) - Number(!b.left_at));
  const byUser = new Map(rows.map((m) => [m.user_id!, m.name])); // current place last, so it wins
  return (userId: string | null) => (userId && userId === data.me ? "You" : (userId && byUser.get(userId)) || "Someone");
}
