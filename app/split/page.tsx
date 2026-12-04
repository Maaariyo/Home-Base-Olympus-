"use client";

import { LoaderCircle, Users } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { PageHeader } from "@/components/AppShell";
import { GroupList } from "@/components/split/GroupList";
import { GroupView } from "@/components/split/GroupView";
import { useSplit, type SplitStore } from "@/components/split/useSplit";
import { Button, buttonClass, Card, EmptyState } from "@/components/ui";
import { PENDING_JOIN } from "@/lib/split";
import { useStore } from "@/lib/store";

export default function SplitPage() {
  return (
    <Suspense fallback={<Loader />}>
      <Split />
    </Suspense>
  );
}

function Split() {
  const params = useSearchParams();
  const split = useSplit();
  const join = params.get("join");
  const g = params.get("g");

  if (join) return <JoinCard token={join} store={split} />;
  if (!split.data)
    return split.error ? (
      <>
        <PageHeader title="Split" />
        <div className="p-6 text-center">
          <p className="font-bold">Couldn&apos;t load your groups</p>
          <p className="mt-1 text-sm text-muted">{split.error}</p>
          <Button variant="secondary" className="mt-4" onClick={() => void split.refresh()}>
            Try again
          </Button>
        </div>
      </>
    ) : (
      <Loader />
    );
  const store = split as SplitStore;
  if (!g) return <GroupList store={store} />;
  const group = store.data.groups.find((x) => x.id === g);
  if (!group)
    return (
      <>
        <PageHeader title="Split" />
        <EmptyState
          icon={<Users />}
          title="This group isn't available"
          body="It may have been deleted, or you are no longer in it."
          action={
            <Link href="/split" className={buttonClass("secondary")}>
              All groups
            </Link>
          }
        />
      </>
    );
  return <GroupView store={store} group={group} tab={params.get("tab")} />;
}

/** Someone opened an invite link: show what it is for and join only when they confirm. */
function JoinCard({ token, store }: { token: string; store: ReturnType<typeof useSplit> }) {
  const router = useRouter();
  const { repo } = useStore();
  const [info, setInfo] = useState<{ group_name: string; member_name: string } | null | undefined>(undefined);
  const [joining, setJoining] = useState(false);
  const forget = () => {
    try {
      localStorage.removeItem(PENDING_JOIN);
    } catch {
      /* storage blocked */
    }
  };

  useEffect(() => {
    let live = true;
    repo.inviteInfo(token).then(
      (i) => live && setInfo(i),
      () => live && setInfo(null),
    );
    return () => {
      live = false;
    };
  }, [repo, token]);
  useEffect(() => {
    if (info === null) forget(); // a used or reset link: stop sending the person back here
  }, [info]);

  const join = async () => {
    setJoining(true);
    let id = "";
    const ok = await store.run(async (r) => {
      id = await r.joinGroup(token);
    }, "You joined the group");
    setJoining(false);
    if (ok) {
      forget();
      router.replace(`/split?g=${id}`); // also takes the token out of the address bar
    }
  };

  return (
    <>
      <PageHeader title="Join a group" />
      <div className="mx-auto max-w-md px-4 py-8">
        <Card className="p-6 text-center">
          {repo.mode === "demo" ? (
            <p className="text-sm text-muted">Invite links work once the site is connected to Supabase. In the demo there are no other accounts to join.</p>
          ) : info === undefined ? (
            <LoaderCircle className="mx-auto animate-spin text-muted" />
          ) : info === null ? (
            <>
              <p className="font-bold">This invite link doesn&apos;t work</p>
              <p className="mt-1 text-sm text-muted">It has been used already or replaced by a newer link. Ask the person who sent it for a new one.</p>
            </>
          ) : (
            <>
              <p className="text-sm text-muted">You were invited to</p>
              <p className="mt-1 text-xl font-extrabold">{info.group_name}</p>
              <p className="mt-3 text-sm">
                You will join as <b>{info.member_name}</b>, and everyone in the group will be able to see your name and the expenses you share.
              </p>
              <Button className="mt-5 w-full" disabled={joining} onClick={() => void join()}>
                Join as {info.member_name}
              </Button>
            </>
          )}
          <button
            type="button"
            className="mt-3 text-sm font-semibold text-muted underline"
            onClick={() => {
              forget();
              router.replace("/split");
            }}
          >
            Not now
          </button>
        </Card>
      </div>
    </>
  );
}

function Loader() {
  return (
    <div className="grid h-64 place-items-center">
      <LoaderCircle className="animate-spin text-muted" />
    </div>
  );
}
