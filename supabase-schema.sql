-- Run once in Supabase Dashboard → SQL Editor before enabling cloud sync.
create table if not exists public.user_workouts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_workouts enable row level security;

drop policy if exists "Users manage their own workout data" on public.user_workouts;
create policy "Users manage their own workout data"
on public.user_workouts for all
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

revoke all on table public.user_workouts from anon;
grant select, insert, update, delete on table public.user_workouts to authenticated;
