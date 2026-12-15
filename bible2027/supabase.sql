-- ════════════════════════════════════════════════════════════════════
--  Bible 2027 — email subscribers (Supabase / Postgres)
--  Run once in a NEW Supabase project: SQL Editor → paste → Run.
--  Safe to re-run: it replaces the functions and keeps existing rows.
--
--  Security model
--  · The table has row-level security ON and no policies, so the public
--    (anon) key can never read, list, change or delete rows directly.
--  · The page can only call three functions: subscribe, confirm, unsubscribe.
--    They never reveal whether an email is already on the list.
--  · Only the mailer (GitHub Actions, service_role key kept as a secret)
--    reads the list and sends email.
--  · Unsubscribing deletes the row (NDPA 2023: keep only what is needed).
-- ════════════════════════════════════════════════════════════════════

create table if not exists public.b27_subscribers (
  id                bigint generated always as identity primary key,
  email             text not null,
  first_name        text not null default '',
  tier              text not null check (tier in ('blaze','marathon','ninety','steady','faithful')),
  reading_order     text not null default 'canonical' check (reading_order in ('canonical','parallel')),
  start_date        date not null,
  version           text not null default 'KJV' check (version in ('KJV','NKJV','NIV','ESV','NLT','AMP','MSG')),
  status            text not null default 'pending' check (status in ('pending','active')),
  confirm_token     uuid not null default gen_random_uuid(),
  unsub_token       uuid not null default gen_random_uuid(),
  confirm_sends     int  not null default 0,
  confirm_sent_at   timestamptz,
  consent_at        timestamptz not null default now(),
  confirmed_at      timestamptz,
  last_sent_on      date,
  created_at        timestamptz not null default now(),
  constraint b27_email_format check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 254),
  constraint b27_name_len check (length(first_name) <= 40),
  constraint b27_start_range check (start_date between date '2026-12-01' and date '2027-12-31')
);
create unique index if not exists b27_subscribers_email_key on public.b27_subscribers (lower(email));
create index if not exists b27_subscribers_status_idx on public.b27_subscribers (status);

alter table public.b27_subscribers enable row level security;
-- No policies on purpose: anon and authenticated roles get nothing.
revoke all on public.b27_subscribers from anon, authenticated;

-- ── subscribe ────────────────────────────────────────────────────────
-- Adds (or refreshes) a pending subscription. The mailer sends the
-- confirmation email. Always answers 'ok' so the list can't be probed.
create or replace function public.b27_subscribe(
  p_email text, p_first_name text, p_tier text, p_order text, p_start date, p_version text
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(trim(p_email));
  v_row   public.b27_subscribers;
begin
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 254 then
    return 'invalid_email';
  end if;
  if p_tier not in ('blaze','marathon','ninety','steady','faithful')
     or coalesce(p_order,'canonical') not in ('canonical','parallel')
     or p_start is null or p_start not between date '2026-12-01' and date '2027-12-31'
     or coalesce(p_version,'KJV') not in ('KJV','NKJV','NIV','ESV','NLT','AMP','MSG') then
    return 'invalid_input';
  end if;
  -- Flood guard: at most 60 new sign-ups an hour across the whole list.
  if (select count(*) from public.b27_subscribers where created_at > now() - interval '1 hour') >= 60 then
    return 'busy';
  end if;

  select * into v_row from public.b27_subscribers where lower(email) = v_email;
  if not found then
    insert into public.b27_subscribers (email, first_name, tier, reading_order, start_date, version)
    values (v_email, left(coalesce(trim(p_first_name),''), 40), p_tier, coalesce(p_order,'canonical'), p_start, coalesce(p_version,'KJV'));
  elsif v_row.status = 'pending' then
    -- Let a pending sign-up update its choices; the confirmation goes out again
    -- only if the last one is over 30 minutes old and fewer than 3 were sent.
    update public.b27_subscribers set
      first_name = left(coalesce(trim(p_first_name),''), 40), tier = p_tier,
      reading_order = coalesce(p_order,'canonical'), start_date = p_start, version = coalesce(p_version,'KJV'),
      confirm_sent_at = case when confirm_sends < 3 and (confirm_sent_at is null or confirm_sent_at < now() - interval '30 minutes')
                             then null else confirm_sent_at end
    where id = v_row.id;
  end if;
  -- Already active: change nothing (a stranger who knows the address can't alter it).
  return 'ok';
end $$;

-- ── confirm ──────────────────────────────────────────────────────────
create or replace function public.b27_confirm(p_token uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_status text; v_created timestamptz;
begin
  select id, status, created_at into v_id, v_status, v_created from public.b27_subscribers where confirm_token = p_token;
  if not found then return 'not_found'; end if;
  if v_status = 'active' then return 'already'; end if;
  if v_created < now() - interval '14 days' then
    delete from public.b27_subscribers where id = v_id;
    return 'expired';
  end if;
  update public.b27_subscribers set status = 'active', confirmed_at = now() where id = v_id;
  return 'ok';
end $$;

-- ── unsubscribe ──────────────────────────────────────────────────────
create or replace function public.b27_unsubscribe(p_token uuid) returns text
language plpgsql security definer set search_path = public as $$
begin
  delete from public.b27_subscribers where unsub_token = p_token;
  return 'ok';
end $$;

-- Only these three functions are callable with the public key.
revoke all on function public.b27_subscribe(text,text,text,text,date,text) from public;
revoke all on function public.b27_confirm(uuid) from public;
revoke all on function public.b27_unsubscribe(uuid) from public;
grant execute on function public.b27_subscribe(text,text,text,text,date,text) to anon, authenticated;
grant execute on function public.b27_confirm(uuid) to anon, authenticated;
grant execute on function public.b27_unsubscribe(uuid) to anon, authenticated;

-- Housekeeping: pending sign-ups never confirmed are removed after 14 days
-- (the mailer calls this each run).
create or replace function public.b27_cleanup() returns int
language sql security definer set search_path = public as $$
  with d as (delete from public.b27_subscribers where status = 'pending' and created_at < now() - interval '14 days' returning 1)
  select count(*)::int from d;
$$;
revoke all on function public.b27_cleanup() from public, anon, authenticated;
grant execute on function public.b27_cleanup() to service_role;
