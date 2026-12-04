-- Home Base (Olympus) schema. Paste into Supabase: SQL Editor -> New query -> Run.
-- Every table is private to its owner: Row Level Security allows only rows where user_id = auth.uid().
-- Safe to re-run: tables are created only if missing; policies and triggers are replaced.

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

create table if not exists public.terms (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  name text not null,
  start_date date not null,
  end_date date not null,
  track_from date not null,
  holidays jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date),
  check (track_from between start_date and end_date)
);

create table if not exists public.subjects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  term_id uuid not null references public.terms on delete cascade,
  name text not null,
  code text not null default '',
  color text not null,
  target_pct int check (target_pct between 50 and 95),
  opening_held int not null default 0 check (opening_held >= 0),
  opening_attended int not null default 0 check (opening_attended between 0 and opening_held),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Assessed components of a subject (quiz, mid-term, project). Score stays null until marked.
create table if not exists public.grade_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  subject_id uuid not null references public.subjects on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  weight numeric not null check (weight > 0 and weight <= 100),
  max_score numeric not null check (max_score > 0),
  score numeric check (score >= 0 and score <= max_score),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.slots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  subject_id uuid not null references public.subjects on delete cascade,
  day int not null check (day between 1 and 7),
  start_time text not null check (start_time ~ '^\d\d:\d\d$'),
  end_time text not null check (end_time ~ '^\d\d:\d\d$' and end_time > start_time),
  room text not null default '',
  kind text not null check (kind in ('LECTURE', 'TUTORIAL', 'LAB')),
  weight int not null default 1 check (weight in (1, 2)),
  effective_from date not null,
  effective_to date check (effective_to is null or effective_to >= effective_from - 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Marks for timetable sessions (slot_id set, one per slot per date) and extra classes (slot_id null).
create table if not exists public.marks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  subject_id uuid not null references public.subjects on delete cascade,
  slot_id uuid references public.slots on delete cascade,
  date date not null,
  start_time text not null check (start_time ~ '^\d\d:\d\d$'),
  end_time text not null check (end_time ~ '^\d\d:\d\d$'),
  weight int not null default 1 check (weight in (1, 2)),
  status text not null check (status in ('UNMARKED', 'PRESENT', 'ABSENT', 'CANCELLED', 'DUTY_LEAVE')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (slot_id, date)
);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  notes text not null default '',
  due_at timestamptz not null,
  assignees text[] not null default '{}',
  reminders jsonb not null default '[]',
  done_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  notes text not null default '',
  category text not null check (category in ('ACADEMIC', 'SOCIAL', 'OTHER')),
  start_at timestamptz not null,
  end_at timestamptz not null check (end_at > start_at),
  all_day boolean not null default false,
  location text not null default '',
  repeat text not null default 'NONE' check (repeat in ('NONE', 'DAILY', 'WEEKLY', 'MONTHLY')),
  repeat_until date,
  skip_dates jsonb not null default '[]',
  reminders jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.events add column if not exists skip_dates jsonb not null default '[]';

create table if not exists public.settings (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

-- Reminder queue. The browser writes planned rows; the `push` function sends due ones every minute.
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  key text not null,
  fire_at timestamptz not null,
  kind text not null,
  owner_id uuid not null,
  title text not null,
  body text not null default '',
  url text not null default '/',
  payload jsonb,
  source text not null default 'plan' check (source in ('plan', 'snooze')),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, key)
);
create index if not exists notifications_due on public.notifications (fire_at) where sent_at is null;
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('TASK', 'EVENT', 'CLASS', 'DIGEST'));

-- The secret address of each user's calendar feed (supabase/functions/calendar). Anyone holding the link can
-- read the feed, so Settings can replace the token, which kills the old link.
create table if not exists public.calendar_feeds (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  time_zone text not null default 'UTC',
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['terms', 'subjects', 'grade_items', 'slots', 'marks', 'tasks', 'events', 'settings', 'push_subscriptions', 'notifications', 'calendar_feeds'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists own_rows on public.%I', t);
    execute format('create policy own_rows on public.%I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
  -- updated_at drives the "changed on another device" check, so the database owns it.
  foreach t in array array['terms', 'subjects', 'grade_items', 'slots', 'marks', 'tasks', 'events', 'settings'] loop
    execute format('drop trigger if exists touch on public.%I', t);
    execute format('create trigger touch before update on public.%I for each row execute function public.touch_updated_at()', t);
  end loop;
end $$;

-- Same-owner references. Row Level Security does not apply to foreign-key checks, so without these one
-- account could attach rows to another account's term, subject or class (for example, a mark that then
-- blocks the owner from marking that class). Each child must share its parent's user_id.
do $$
declare c record;
begin
  for c in select * from (values
    ('terms', 'terms_id_user_key', 'unique (id, user_id)'),
    ('subjects', 'subjects_id_user_key', 'unique (id, user_id)'),
    ('slots', 'slots_id_user_key', 'unique (id, user_id)'),
    ('subjects', 'subjects_term_owner_fk', 'foreign key (term_id, user_id) references public.terms (id, user_id) on delete cascade'),
    ('grade_items', 'grade_items_subject_owner_fk', 'foreign key (subject_id, user_id) references public.subjects (id, user_id) on delete cascade'),
    ('slots', 'slots_subject_owner_fk', 'foreign key (subject_id, user_id) references public.subjects (id, user_id) on delete cascade'),
    ('marks', 'marks_subject_owner_fk', 'foreign key (subject_id, user_id) references public.subjects (id, user_id) on delete cascade'),
    ('marks', 'marks_slot_owner_fk', 'foreign key (slot_id, user_id) references public.slots (id, user_id) on delete cascade')
  ) as v(tbl, name, def) loop
    if not exists (select 1 from pg_constraint where conname = c.name) then
      execute format('alter table public.%I add constraint %I %s', c.tbl, c.name, c.def);
    end if;
  end loop;
end $$;

-- Reminder queue hardening. Accounts may read, add and remove their own planned reminders, but never
-- edit them or mark them sent: only the push function (service role) does that.
drop policy if exists own_rows on public.notifications;
drop policy if exists own_select on public.notifications;
drop policy if exists own_insert on public.notifications;
drop policy if exists own_delete on public.notifications;
create policy own_select on public.notifications for select to authenticated using (user_id = auth.uid());
create policy own_insert on public.notifications for insert to authenticated with check (user_id = auth.uid());
create policy own_delete on public.notifications for delete to authenticated using (user_id = auth.uid());
create index if not exists notifications_user_unsent on public.notifications (user_id) where sent_at is null;

-- A planned reminder must be unsent, not in the past, and one account cannot flood the shared queue.
create or replace function public.check_notification() returns trigger language plpgsql as $$
begin
  if current_user = 'authenticated' then
    new.sent_at := null;
    if new.fire_at < now() - interval '1 minute' then
      raise exception 'Reminder time is in the past' using errcode = 'check_violation';
    end if;
    if (select count(*) from public.notifications where user_id = new.user_id and sent_at is null) >= 3000 then
      raise exception 'Too many reminders planned' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists check_notification on public.notifications;
create trigger check_notification before insert on public.notifications for each row execute function public.check_notification();

-- Push endpoints: HTTPS on a known browser push service only (the push function checks the same list).
-- NOT VALID: checks new and changed rows without failing a re-run on rows saved before this rule.
alter table public.push_subscriptions drop constraint if exists push_subscriptions_https;
alter table public.push_subscriptions drop constraint if exists push_subscriptions_host;
alter table public.push_subscriptions add constraint push_subscriptions_host check (
  endpoint ~ '^https://(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/'
  and char_length(endpoint) <= 1000 and char_length(p256dh) <= 200 and char_length(auth) <= 100
) not valid;

-- At most 10 devices per account.
create or replace function public.check_push_subscription() returns trigger language plpgsql as $$
begin
  if current_user = 'authenticated' and (select count(*) from public.push_subscriptions where user_id = new.user_id) >= 10 then
    raise exception 'Too many devices have reminders turned on' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists check_push_subscription on public.push_subscriptions;
create trigger check_push_subscription before insert on public.push_subscriptions for each row execute function public.check_push_subscription();

-- Size limits, so no account can fill the shared database (the free plan turns read-only when full).
do $$
declare c record;
begin
  for c in select * from (values
    ('notifications', 'notifications_size', 'char_length(key) <= 200 and char_length(title) <= 200 and char_length(body) <= 500 and char_length(url) <= 200 and (payload is null or pg_column_size(payload) <= 2000)'),
    ('tasks', 'tasks_size', 'char_length(notes) <= 5000 and cardinality(assignees) <= 20 and pg_column_size(reminders) <= 2000'),
    ('events', 'events_size', 'char_length(notes) <= 5000 and char_length(location) <= 200 and pg_column_size(reminders) <= 2000 and pg_column_size(skip_dates) <= 8000'),
    ('terms', 'terms_size', 'char_length(name) <= 120 and pg_column_size(holidays) <= 20000'),
    ('subjects', 'subjects_size', 'char_length(name) <= 120 and char_length(code) <= 20 and char_length(color) <= 20'),
    ('slots', 'slots_size', 'char_length(room) <= 120'),
    ('settings', 'settings_size', 'pg_column_size(data) <= 20000'),
    ('calendar_feeds', 'calendar_feeds_size', 'char_length(time_zone) <= 64')
  ) as v(tbl, name, def) loop
    execute format('alter table public.%I drop constraint if exists %I', c.tbl, c.name);
    execute format('alter table public.%I add constraint %I check (%s) not valid', c.tbl, c.name, c.def);
  end loop;
end $$;

-- The sender's batches: due reminders, oldest first, at most `per_user` per account, claimed (marked sent)
-- in the same statement so two overlapping runs never send one twice. Service role only.
create or replace function public.claim_due_notifications(batch int default 100, per_user int default 10)
returns setof public.notifications language sql as $$
  with due as (
    select id, fire_at, row_number() over (partition by user_id order by fire_at) as n
    from public.notifications
    where sent_at is null and fire_at <= now() and fire_at >= now() - interval '6 hours'
  ), picked as (
    select id from due where n <= per_user order by fire_at limit batch
  )
  update public.notifications set sent_at = now()
  where id in (select id from picked) and sent_at is null
  returning *;
$$;
revoke all on function public.claim_due_notifications(int, int) from public;
do $$
begin
  -- Supabase grants new functions to its API roles by default; this one must not be callable by users.
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function public.claim_due_notifications(int, int) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on function public.claim_due_notifications(int, int) from authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.claim_due_notifications(int, int) to service_role; end if;
end $$;

-- ============================================================================================
-- Split: expenses shared between accounts. Unlike everything above, these rows are shared by the
-- members of a group. Members can read their groups; nobody writes directly. Every change goes
-- through a checked function below (membership, amounts that add up, stale-edit check).
-- ============================================================================================

create table if not exists public.split_groups (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references auth.users on delete set null,
  name text not null check (char_length(name) between 1 and 80),
  kind text not null default 'OTHER' check (kind in ('TRIP', 'HOME', 'COUPLE', 'OTHER')),
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  simplify boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A person in a group: an account (user_id) or, until they join with the invite link, just a name.
create table if not exists public.split_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.split_groups on delete cascade,
  user_id uuid references auth.users on delete set null,
  name text not null check (char_length(name) between 1 and 60),
  invite_token uuid unique default gen_random_uuid(),
  left_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One current place per account per group; a past place (left_at set) does not block joining again.
alter table public.split_members drop constraint if exists split_members_group_id_user_id_key;
create unique index if not exists split_members_one_current on public.split_members (group_id, user_id) where left_at is null;

-- Amounts are whole minor units (paise). A payment (settle-up) is an expense with is_payment.
create table if not exists public.split_expenses (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.split_groups on delete cascade,
  description text not null check (char_length(description) between 1 and 120),
  category text not null default 'General' check (char_length(category) between 1 and 40),
  spent_on date not null,
  amount bigint not null check (amount > 0 and amount <= 100000000000),
  is_payment boolean not null default false,
  split_mode text not null default 'EQUAL' check (split_mode in ('EQUAL', 'EXACT', 'PERCENT', 'SHARES')),
  notes text not null default '' check (char_length(notes) <= 1000),
  repeat text not null default 'NONE' check (repeat in ('NONE', 'WEEKLY', 'FORTNIGHTLY', 'MONTHLY', 'YEARLY')),
  repeat_of uuid references public.split_expenses on delete set null,
  created_by uuid references auth.users on delete set null,
  updated_by uuid references auth.users on delete set null,
  deleted_at timestamptz,
  deleted_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (repeat_of, spent_on)
);

-- Who paid and who owes, per expense. A person with history cannot be deleted (no cascade from members).
create table if not exists public.split_shares (
  expense_id uuid not null references public.split_expenses on delete cascade,
  member_id uuid not null references public.split_members,
  paid bigint not null default 0 check (paid >= 0),
  owed bigint not null default 0 check (owed >= 0),
  input numeric check (input is null or (input >= 0 and input <= 1000000)),
  primary key (expense_id, member_id)
);
alter table public.split_expenses drop constraint if exists split_expenses_amount_check;
alter table public.split_expenses add constraint split_expenses_amount_check check (amount > 0 and amount <= 100000000000) not valid;
alter table public.split_expenses drop constraint if exists split_expenses_date;
alter table public.split_expenses add constraint split_expenses_date check (spent_on between '2000-01-01' and '2100-12-31') not valid;
create index if not exists split_members_user on public.split_members (user_id) where left_at is null;
create index if not exists split_expenses_group on public.split_expenses (group_id);
create index if not exists split_shares_member on public.split_shares (member_id);

create or replace function public.split_is_member(gid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.split_members where group_id = gid and user_id = auth.uid() and left_at is null);
$$;

create or replace function public.split_member_balance(mid uuid) returns bigint
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(sum(s.paid - s.owed), 0)::bigint
  from public.split_shares s join public.split_expenses e on e.id = s.expense_id
  where s.member_id = mid and e.deleted_at is null;
$$;

do $$
declare t text;
begin
  foreach t in array array['split_groups', 'split_members', 'split_expenses'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop trigger if exists touch on public.%I', t);
    execute format('create trigger touch before update on public.%I for each row execute function public.touch_updated_at()', t);
  end loop;
  alter table public.split_shares enable row level security;
end $$;
create or replace function public.split_drop_group(gid uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  delete from public.split_expenses where group_id = gid;
  delete from public.split_groups where id = gid;
$$;

-- Read-only for members; there are no insert, update or delete policies, so direct writes are refused.
drop policy if exists members_read on public.split_groups;
create policy members_read on public.split_groups for select to authenticated using (public.split_is_member(id));
drop policy if exists members_read on public.split_members;
create policy members_read on public.split_members for select to authenticated using (public.split_is_member(group_id));
drop policy if exists members_read on public.split_expenses;
create policy members_read on public.split_expenses for select to authenticated using (public.split_is_member(group_id));
drop policy if exists members_read on public.split_shares;
create policy members_read on public.split_shares for select to authenticated
  using (public.split_is_member((select e.group_id from public.split_expenses e where e.id = expense_id)));

create or replace function public.split_require_member(gid uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.split_is_member(gid) then raise exception 'You are not in this group' using errcode = '42501'; end if;
end $$;

create or replace function public.split_create_group(p_name text, p_kind text, p_currency text, p_my_name text, p_people text[] default '{}')
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare gid uuid; uid uuid := auth.uid(); n text;
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if (select count(*) from split_members where user_id = uid and left_at is null) >= 100 then
    raise exception 'You are in too many groups' using errcode = 'check_violation';
  end if;
  if coalesce(cardinality(p_people), 0) > 49 then raise exception 'A group can have up to 50 people' using errcode = 'check_violation'; end if;
  insert into split_groups (created_by, name, kind, currency) values (uid, trim(p_name), p_kind, p_currency) returning id into gid;
  insert into split_members (group_id, user_id, name, invite_token) values (gid, uid, trim(p_my_name), null);
  foreach n in array coalesce(p_people, '{}') loop
    if trim(n) <> '' then insert into split_members (group_id, name) values (gid, trim(n)); end if;
  end loop;
  return gid;
end $$;

create or replace function public.split_update_group(p_group uuid, p_name text, p_kind text, p_simplify boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform split_require_member(p_group);
  update split_groups set name = trim(p_name), kind = p_kind, simplify = p_simplify where id = p_group;
end $$;

create or replace function public.split_add_member(p_group uuid, p_name text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare mid uuid;
begin
  perform split_require_member(p_group);
  if (select count(*) from split_members where group_id = p_group and left_at is null) >= 50 then
    raise exception 'A group can have up to 50 people' using errcode = 'check_violation';
  end if;
  insert into split_members (group_id, name) values (p_group, trim(p_name)) returning id into mid;
  return mid;
end $$;

create or replace function public.split_rename_member(p_member uuid, p_name text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform split_require_member((select group_id from split_members where id = p_member));
  update split_members set name = trim(p_name) where id = p_member and left_at is null and (user_id is null or user_id = auth.uid());
  if not found then raise exception 'People who have joined choose their own name.' using errcode = '42501'; end if;
end $$;

-- A fresh invite link for someone who has not joined yet (the old link stops working).
create or replace function public.split_reset_invite(p_member uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare tok uuid;
begin
  perform split_require_member((select group_id from split_members where id = p_member));
  update split_members set invite_token = gen_random_uuid()
  where id = p_member and user_id is null and left_at is null returning invite_token into tok;
  if tok is null then raise exception 'This person has already joined' using errcode = 'check_violation'; end if;
  return tok;
end $$;

-- Removing someone (or leaving) needs a zero balance and no repeating expense that includes them. Others can
-- remove only people who have not joined; someone who joined leaves by themselves, so nobody loses access to
-- a group they are in. A person with history stays as "left" so past expenses keep their name.
create or replace function public.split_remove_member(p_member uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare m split_members;
begin
  select * into m from split_members where id = p_member and left_at is null for update;
  if not found then raise exception 'Not found' using errcode = 'no_data_found'; end if;
  perform split_require_member(m.group_id);
  if m.user_id is not null and m.user_id <> auth.uid() then
    raise exception '% has joined this group, so only they can leave it.', m.name using errcode = '42501';
  end if;
  if split_member_balance(p_member) <> 0 then
    raise exception '% still has a balance in this group. Settle up first.', m.name using errcode = 'check_violation';
  end if;
  if exists (select 1 from split_shares s join split_expenses e on e.id = s.expense_id
             where s.member_id = p_member and e.repeat <> 'NONE' and e.deleted_at is null) then
    raise exception '% is part of a repeating expense. Stop it repeating first.', m.name using errcode = 'check_violation';
  end if;
  if exists (select 1 from split_shares where member_id = p_member) then
    update split_members set left_at = now(), invite_token = null where id = p_member;
  else
    delete from split_members where id = p_member;
  end if;
  -- Nobody with an account left: nobody can see the group any more, so remove it.
  if not exists (select 1 from split_members where group_id = m.group_id and user_id is not null and left_at is null) then
    perform split_drop_group(m.group_id);
  end if;
end $$;

-- What an invite link is for, so the page can ask "Join Goa trip as Rahul?".
create or replace function public.split_invite_info(p_token uuid)
returns table (group_name text, member_name text) language sql stable security definer set search_path = public, pg_temp as $$
  select g.name, m.name from split_members m join split_groups g on g.id = m.group_id
  where auth.uid() is not null and m.invite_token = p_token and m.user_id is null and m.left_at is null;
$$;

-- Claims the invited person's place in the group for this account. Each link works once.
create or replace function public.split_join(p_token uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare m split_members; uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into m from split_members where invite_token = p_token and user_id is null and left_at is null for update;
  if not found then raise exception 'This invite link has already been used or was replaced.' using errcode = 'no_data_found'; end if;
  if split_is_member(m.group_id) then raise exception 'You are already in this group.' using errcode = 'check_violation'; end if;
  if (select count(*) from split_members where user_id = uid and left_at is null) >= 100 then
    raise exception 'You are in too many groups' using errcode = 'check_violation';
  end if;
  update split_members set user_id = uid, invite_token = null where id = m.id;
  return m.group_id;
end $$;

-- Adds or edits an expense and its shares in one step. Same checks as checkExpense() in lib/split.ts.
create or replace function public.split_save_expense(p_expense jsonb, p_shares jsonb, p_seen timestamptz default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  e_id uuid := (p_expense->>'id')::uuid;
  g uuid := (p_expense->>'group_id')::uuid;
  amt bigint := (p_expense->>'amount')::bigint;
  pay boolean := coalesce((p_expense->>'is_payment')::boolean, false);
  old split_expenses;
  n int; people int; paid_sum numeric; owed_sum numeric; payers int; owers int;
begin
  perform split_require_member(g);
  if jsonb_typeof(p_shares) is distinct from 'array' then raise exception 'Choose who paid and who it''s for' using errcode = 'check_violation'; end if;
  select count(*), count(distinct x->>'member_id'), sum((x->>'paid')::bigint), sum((x->>'owed')::bigint),
         count(*) filter (where (x->>'paid')::bigint > 0), count(*) filter (where (x->>'owed')::bigint > 0)
    into n, people, paid_sum, owed_sum, payers, owers
  from jsonb_array_elements(p_shares) x;
  if n = 0 or n > 50 then raise exception 'Choose who paid and who it''s for' using errcode = 'check_violation'; end if;
  if people <> n then raise exception 'Each person can appear once' using errcode = 'check_violation'; end if;
  if exists (select 1 from jsonb_array_elements(p_shares) x where (x->>'paid')::bigint < 0 or (x->>'owed')::bigint < 0) then
    raise exception 'Amounts must be positive' using errcode = 'check_violation';
  end if;
  if paid_sum is distinct from amt then raise exception 'What people paid must add up to the total' using errcode = 'check_violation'; end if;
  if owed_sum is distinct from amt then raise exception 'The split must add up to the total' using errcode = 'check_violation'; end if;
  if pay and (payers <> 1 or owers <> 1 or exists (select 1 from jsonb_array_elements(p_shares) x where (x->>'paid')::bigint > 0 and (x->>'owed')::bigint > 0)) then
    raise exception 'A payment goes from one person to another' using errcode = 'check_violation';
  end if;
  -- Lock the people named, so nobody can be removed halfway through this save.
  perform 1 from split_members where id in (select (x->>'member_id')::uuid from jsonb_array_elements(p_shares) x) for share;
  -- Everyone must be in this group now, or already have been part of this expense (someone who left).
  if exists (select 1 from jsonb_array_elements(p_shares) x where not exists (
      select 1 from split_members m where m.id = (x->>'member_id')::uuid and m.group_id = g
        and (m.left_at is null or exists (select 1 from split_shares s where s.expense_id = e_id and s.member_id = m.id)))) then
    raise exception 'Someone in this expense is not in the group' using errcode = 'check_violation';
  end if;

  select * into old from split_expenses where id = e_id for update;
  if found then
    if old.group_id <> g then raise exception 'Not found' using errcode = 'no_data_found'; end if;
    if old.deleted_at is not null then raise exception 'This expense was deleted.' using errcode = 'check_violation'; end if;
    if p_seen is null or old.updated_at <> p_seen then
      raise exception 'This changed on another device. The latest version is loaded; please try again.' using errcode = '40001';
    end if;
    -- Someone who left cannot settle up any more, so their part stays exactly as it was and nothing repeats.
    if exists (select 1 from split_shares s join split_members m on m.id = s.member_id
               where s.expense_id = e_id and m.left_at is not null
                 and not exists (select 1 from jsonb_array_elements(p_shares) x
                                 where (x->>'member_id')::uuid = s.member_id and (x->>'paid')::bigint = s.paid and (x->>'owed')::bigint = s.owed))
       or (coalesce(p_expense->>'repeat', 'NONE') <> 'NONE'
           and exists (select 1 from split_shares s join split_members m on m.id = s.member_id where s.expense_id = e_id and m.left_at is not null)) then
      raise exception 'Someone in this expense has left the group, so their part cannot change.' using errcode = 'check_violation';
    end if;
    update split_expenses set description = trim(p_expense->>'description'), category = p_expense->>'category',
      spent_on = (p_expense->>'spent_on')::date, amount = amt, is_payment = pay, split_mode = p_expense->>'split_mode',
      notes = coalesce(p_expense->>'notes', ''), repeat = case when old.repeat_of is null then coalesce(p_expense->>'repeat', 'NONE') else 'NONE' end, updated_by = uid
    where id = e_id;
    delete from split_shares where expense_id = e_id;
  else
    if (select count(*) from split_expenses where group_id = g) >= 10000 then
      raise exception 'This group has too many expenses' using errcode = 'check_violation';
    end if;
    insert into split_expenses (id, group_id, description, category, spent_on, amount, is_payment, split_mode, notes, repeat, created_by, updated_by)
    values (e_id, g, trim(p_expense->>'description'), p_expense->>'category', (p_expense->>'spent_on')::date, amt, pay,
            p_expense->>'split_mode', coalesce(p_expense->>'notes', ''), coalesce(p_expense->>'repeat', 'NONE'), uid, uid);
  end if;
  insert into split_shares (expense_id, member_id, paid, owed, input)
  select e_id, (x->>'member_id')::uuid, (x->>'paid')::bigint, (x->>'owed')::bigint, (x->>'input')::numeric
  from jsonb_array_elements(p_shares) x;
  return e_id;
end $$;

-- Deleting keeps the expense (shown in the group's activity) so anyone in the group can restore it.
create or replace function public.split_delete_expense(p_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform split_require_member((select group_id from split_expenses where id = p_id));
  if exists (select 1 from split_shares s join split_members m on m.id = s.member_id where s.expense_id = p_id and m.left_at is not null) then
    raise exception 'Someone in this expense has left the group, so it cannot be deleted.' using errcode = 'check_violation';
  end if;
  update split_expenses set deleted_at = now(), deleted_by = auth.uid(), updated_by = auth.uid() where id = p_id and deleted_at is null;
end $$;

create or replace function public.split_restore_expense(p_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform split_require_member((select group_id from split_expenses where id = p_id));
  if exists (select 1 from split_shares s join split_members m on m.id = s.member_id where s.expense_id = p_id and m.left_at is not null) then
    raise exception 'Someone in this expense has left the group, so it cannot come back.' using errcode = 'check_violation';
  end if;
  update split_expenses set deleted_at = null, deleted_by = null, updated_by = auth.uid() where id = p_id and deleted_at is not null;
end $$;

-- Only the person who created the group, and only once nobody else who joined is still in it (each of them
-- left at a zero balance), so nobody's records disappear without their say.
create or replace function public.split_delete_group(p_group uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform split_require_member(p_group);
  if (select created_by from split_groups where id = p_group) is distinct from auth.uid() then
    raise exception 'Only the person who created the group can delete it.' using errcode = '42501';
  end if;
  if exists (select 1 from split_members m where m.group_id = p_group and m.user_id is not null and m.user_id <> auth.uid() and m.left_at is null) then
    raise exception 'Others have joined this group. It can be deleted once they have left; you can leave it yourself.' using errcode = 'check_violation';
  end if;
  perform split_drop_group(p_group);
end $$;

-- Creates the copies of repeating expenses that are due (up to 60 per expense per call). Safe to run from
-- several devices at once: a copy is unique per original and date.
create or replace function public.split_generate_repeats(p_group uuid)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare t split_expenses; d date; new_id uuid; made int := 0; k int; k0 int; last_copy date; batch int;
  room int := 10000 - (select count(*) from split_expenses where group_id = p_group);
begin
  perform split_require_member(p_group);
  for t in select * from split_expenses e where group_id = p_group and repeat <> 'NONE' and repeat_of is null and deleted_at is null
      and not exists (select 1 from split_shares s join split_members m on m.id = s.member_id where s.expense_id = e.id and m.left_at is not null)
      order by spent_on loop
    exit when made >= least(room, 200);
    -- Carry on after the latest copy (deleted copies count, so they are not made again); at most 60 per call.
    last_copy := coalesce((select max(spent_on) from split_expenses where repeat_of = t.id), t.spent_on);
    batch := 0;
    -- How many periods the latest copy is past the first date, so the loop starts there instead of counting up.
    k0 := greatest(0, case t.repeat
      when 'WEEKLY' then (last_copy - t.spent_on) / 7
      when 'FORTNIGHTLY' then (last_copy - t.spent_on) / 14
      when 'MONTHLY' then (extract(year from last_copy) * 12 + extract(month from last_copy) - extract(year from t.spent_on) * 12 - extract(month from t.spent_on))::int
      else (extract(year from last_copy) - extract(year from t.spent_on))::int end);
    for k in k0 + 1 .. k0 + 10000 loop
      d := case t.repeat
        when 'WEEKLY' then t.spent_on + 7 * k
        when 'FORTNIGHTLY' then t.spent_on + 14 * k
        when 'MONTHLY' then (t.spent_on + make_interval(months => k))::date
        else (t.spent_on + make_interval(years => k))::date end;
      exit when d > current_date or batch >= 60 or made >= least(room, 200);
      continue when d <= last_copy;
      new_id := null;
      insert into split_expenses (group_id, description, category, spent_on, amount, is_payment, split_mode, notes, repeat, repeat_of, created_by, updated_by)
      values (t.group_id, t.description, t.category, d, t.amount, t.is_payment, t.split_mode, t.notes, 'NONE', t.id, t.created_by, t.created_by)
      on conflict (repeat_of, spent_on) do nothing returning id into new_id;
      if new_id is not null then
        insert into split_shares (expense_id, member_id, paid, owed, input) select new_id, member_id, paid, owed, input from split_shares where expense_id = t.id;
        made := made + 1;
        batch := batch + 1;
      end if;
    end loop;
  end loop;
  return made;
end $$;

-- Who may call what: the checked functions for signed-in people; the helpers for nobody outside SQL.
do $$
declare f text;
begin
  foreach f in array array[
    'split_is_member(uuid)', 'split_member_balance(uuid)', 'split_require_member(uuid)', 'split_drop_group(uuid)',
    'split_create_group(text, text, text, text, text[])', 'split_update_group(uuid, text, text, boolean)',
    'split_add_member(uuid, text)', 'split_rename_member(uuid, text)', 'split_reset_invite(uuid)', 'split_remove_member(uuid)',
    'split_invite_info(uuid)', 'split_join(uuid)', 'split_save_expense(jsonb, jsonb, timestamptz)',
    'split_delete_expense(uuid)', 'split_restore_expense(uuid)', 'split_delete_group(uuid)', 'split_generate_repeats(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      if f in ('split_member_balance(uuid)', 'split_require_member(uuid)', 'split_drop_group(uuid)') then
        execute format('revoke all on function public.%s from authenticated', f);
      else
        execute format('grant execute on function public.%s to authenticated', f);
      end if;
    end if;
  end loop;
end $$;
