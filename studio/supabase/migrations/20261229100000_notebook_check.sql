-- Evening check: a photo of the day's notebook page is read by Gemini and
-- compared with the bills in the app. The read-notebook function does all the
-- work, so nobody can change or remove a page from a phone. Only an owner can
-- set a wrong photo aside, and it is kept even then.

create table public.notebook_pages (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  photo_path text not null,
  -- waiting = photo saved, not read yet (Gemini was busy or offline)
  status text not null default 'waiting' check (status in ('waiting', 'read')),
  tries smallint not null default 0,
  page_day date,
  entries jsonb not null default '[]',
  taken_by uuid not null references public.profiles (id),
  taken_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references public.profiles (id)
);
create index on public.notebook_pages (day);
alter table public.notebook_pages enable row level security;
revoke all on public.notebook_pages from public, anon, authenticated;
grant all on public.notebook_pages to service_role;

/** One day's bills, in the shape the comparison needs. Server only. */
create function public.notebook_bills(p_day date) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', v.id, 'client', v.client_name, 'total', v.total, 'by', v.created_by,
    'cash', v.paid_cash, 'upi', v.paid_upi, 'card', v.paid_card, 'udhaar', v.paid_udhaar, 'advance', v.paid_advance,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('service', l.service_id, 'name', l.service_name,
        'amount', l.price - l.discount, 'staff', to_jsonb(l.staff_id || l.shared_with)) order by l.sort), '[]')
      from visit_lines l where l.visit_id = v.id)) order by v.created_at), '[]')
  from visits v where v.visit_date = p_day and not v.voided
$$;
revoke execute on function public.notebook_bills(date) from public, anon, authenticated;
grant execute on function public.notebook_bills(date) to service_role;

-- A private place for the photos. (The test database has no storage.)
do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('notebook', 'notebook', false) on conflict (id) do nothing;
  end if;
end $$;
