-- What employees may see and change: they put data in, the money stays with the owner.
-- Bills can be corrected all day, and every correction keeps what the bill said before.

-- ============================================================
-- 1. Correcting a bill
-- ============================================================
create table public.visit_edits (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.visits (id),
  edited_by uuid references public.profiles (id),
  edited_at timestamptz not null default now(),
  -- The whole bill in words, as it stood before and after.
  before text not null,
  after text not null
);
create index on public.visit_edits (visit_id);
alter table public.visit_edits enable row level security;
create policy visit_edits_read on public.visit_edits for select to authenticated using (public.is_owner());
revoke all on public.visit_edits from public, anon, authenticated;
grant select on public.visit_edits to authenticated;
grant all on public.visit_edits to service_role;

/** A bill in one line of words. */
create function public.visit_words(p_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select concat_ws(' | ',
    'Client: ' || coalesce(nullif(concat_ws(' ', v.client_name, v.client_phone), ''), 'no name'),
    (select string_agg(l.service_name || ' (' || coalesce(p.display_name, '?')
         || coalesce((select string_agg(' + ' || o.display_name, '' order by o.display_name) from profiles o where o.id = any(l.shared_with)), '')
         || ') Rs ' || l.price, ', ' order by l.sort)
       from visit_lines l left join profiles p on p.id = l.staff_id where l.visit_id = v.id),
    case when v.discount > 0 then 'Discount Rs ' || v.discount || coalesce(' (' || v.discount_note || ')', '') end,
    'Total Rs ' || v.total,
    nullif(concat_ws(', ', case when v.paid_cash > 0 then 'Cash ' || v.paid_cash end, case when v.paid_upi > 0 then 'UPI ' || v.paid_upi end,
      case when v.paid_card > 0 then 'Card ' || v.paid_card end, case when v.paid_udhaar > 0 then 'Udhaar ' || v.paid_udhaar end,
      case when v.paid_advance > 0 then 'Advance ' || v.paid_advance end), ''))
  from visits v where v.id = p_id
$$;

/** Locks a bill that is about to be changed or cancelled, or says why it can't be. */
create function public.bill_to_change(p_id uuid) returns public.visits
language plpgsql security definer set search_path = public as $$
declare v visits;
begin
  select * into v from visits where id = p_id for update;
  if not found then raise exception 'Entry not found.'; end if;
  if not public.is_owner() then
    if not public.is_staff() or v.created_by <> auth.uid() then raise exception 'Not allowed.'; end if;
    if v.visit_date <> public.today_ist() then
      raise exception 'Bills can only be changed on the same day. Ask Namita ma''am.';
    end if;
  end if;
  if v.voided then raise exception 'This entry is already cancelled.'; end if;
  if exists (select 1 from udhaar_collections where visit_id = p_id and not voided) then
    raise exception 'Udhaar has already been collected on this entry. Cancel that first.';
  end if;
  return v;
end $$;
revoke execute on function public.visit_words(uuid), public.bill_to_change(uuid) from public, anon, authenticated;

-- As before, but employees can cancel their own bill all day, not only for 15 minutes.
create or replace function public.void_visit(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bill_to_change(p_id);
  update visits set voided = true, void_reason = coalesce(nullif(trim(p_reason), ''), 'Cancelled'),
      voided_at = now(), voided_by = auth.uid()
    where id = p_id;
  update appointments set status = 'booked', visit_id = null where visit_id = p_id;
end $$;

/**
 * Corrects a bill. p is the whole bill, as log_visit takes it; its day, its booking and who made it stay.
 * It is first saved as a new bill, so every rule for a bill holds here too, then moved into the old one.
 */
create function public.edit_visit(p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v visits;
  n visits;
  v_new uuid;
  v_request uuid := nullif(p ->> 'request_id', '')::uuid;
  v_before text;
  v_after text;
begin
  v := bill_to_change(p_id);
  if v_request is not null and not first_time(v_request, 'edit', p_id || (p - 'request_id')::text) then return; end if;
  v_before := visit_words(p_id);

  update appointments set status = 'booked', visit_id = null where visit_id = p_id;
  v_new := public.log_visit((p - 'request_id') || jsonb_build_object('visit_date', v.visit_date, 'appointment_id', v.appointment_id));
  select * into n from visits where id = v_new;

  delete from visit_lines where visit_id = p_id;
  update visit_lines set visit_id = p_id where visit_id = n.id;
  update appointments set visit_id = p_id where visit_id = n.id;
  update visits set client_name = n.client_name, client_phone = n.client_phone, total = n.total, discount = n.discount,
      discount_note = n.discount_note, paid_cash = n.paid_cash, paid_upi = n.paid_upi, paid_card = n.paid_card,
      paid_udhaar = n.paid_udhaar, paid_advance = n.paid_advance
    where id = p_id;
  delete from visits where id = n.id;
  delete from audit_log where table_name = 'visits' and row_id = n.id::text;

  v_after := visit_words(p_id);
  if v_after <> v_before then
    insert into visit_edits (visit_id, edited_by, before, after) values (p_id, auth.uid(), v_before, v_after);
  end if;
end $$;
revoke execute on function public.edit_visit(uuid, jsonb) from public, anon;
grant execute on function public.edit_visit(uuid, jsonb) to authenticated;

-- ============================================================
-- 2. No money for employees
-- ============================================================

-- As before; amounts only for the owner. by_me: it is on a bill this person made.
drop function public.my_work(date, date);
create function public.my_work(p_from date, p_to date)
returns table (day date, service_name text, list_price integer, price integer, discount integer,
               logged_at timestamptz, staff_ids uuid[], by_me boolean)
language sql stable security definer set search_path = public as $$
  select v.visit_date, l.service_name, case when own then l.list_price end, case when own then l.price end, case when own then l.discount end,
    v.created_at, l.staff_id || l.shared_with, v.created_by = auth.uid()
  from (select public.is_owner() as own) o
  cross join public.visit_lines l
  join public.visits v on v.id = l.visit_id
  where public.is_member() and (l.staff_id = auth.uid() or auth.uid() = any(l.shared_with))
    and v.visit_date between p_from and p_to and not v.voided
  order by v.visit_date desc, v.created_at desc, l.sort
$$;
revoke execute on function public.my_work(date, date) from public, anon;
grant execute on function public.my_work(date, date) to authenticated, service_role;

-- As before; employees see each offer with its price and rules, and note payments, but not what a client
-- has paid or owes: only the payments they noted themselves today, so a mistake can be taken back.
create or replace function public.offers_board() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  own boolean := public.is_owner();
begin
  if not (own or public.is_staff()) then raise exception 'Not allowed.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', o.id, 'name', o.name, 'price', o.price, 'pay', o.pay, 'details', o.details,
      'starts_on', o.starts_on, 'ends_on', o.ends_on, 'valid_days', o.valid_days, 'active', o.active,
      'live', o.active and o.starts_on <= public.today_ist() and coalesce(o.ends_on >= public.today_ist(), true),
      'items', (select jsonb_agg(jsonb_build_object('service_id', i.service_id, 'label', i.label,
                  'name_en', coalesce(s.name_en, i.label), 'name_hi', coalesce(s.name_hi, i.label), 'qty', i.qty) order by i.sort)
                from offer_items i left join services s on s.id = i.service_id where i.offer_id = o.id),
      'clients', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.client_name,
          'phone', case when own then r.client_phone end, 'phone_end', right(r.client_phone, 4),
          'joined_on', r.joined_on, 'valid_till', r.valid_till, 'state', r.state, 'items', r.items,
          'details', r.details, 'pay', r.pay, 'price', case when own then r.price end, 'paid', case when own then r.paid end,
          'due', case when own then r.due end, 'payments', case when own then r.payments else
            (select coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'amount', y.amount, 'paid_on', y.paid_on) order by y.created_at), '[]')
             from client_offer_payments y where y.client_offer_id = r.id and not y.voided and y.created_by = auth.uid() and y.paid_on = public.today_ist()) end)
          order by r.joined_on desc, r.client_name)
        from offer_board_rows() r where r.offer_id = o.id), '[]')
    ) order by o.active desc, o.created_at desc) from offers o), '[]');
end $$;

-- As before; past visits only for the owner. first_bill: nothing billed to this number yet. known: she is in the client list.
create or replace function public.client_card(p_phone text) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not (public.is_owner() or public.is_staff()) then null else (
    select jsonb_build_object(
      'phone', p_phone,
      'name', coalesce(c.name, (select client_name from public.visits where client_phone = p_phone and client_name is not null and not voided order by created_at desc limit 1)),
      'known', c.phone is not null,
      'first_bill', not exists (select 1 from public.visits where client_phone = p_phone and not voided),
      'notes', c.notes,
      'birth_day', c.birth_day,
      'birth_month', c.birth_month,
      'review_asked_on', c.review_asked_on,
      'came_before', c.came_before,
      'heard_from', coalesce(c.heard_from, public.enquiry_heard_from(p_phone))
    ) || case when not public.is_owner() then '{}' else jsonb_build_object(
      'visits', (select count(*) from public.visits where client_phone = p_phone and not voided),
      'last_visit', (select max(visit_date) from public.visits where client_phone = p_phone and not voided),
      'last_services', (select string_agg(vl.service_name, ', ' order by vl.sort) from public.visit_lines vl
                        where vl.visit_id = (select id from public.visits where client_phone = p_phone and not voided
                                             order by visit_date desc, created_at desc limit 1)),
      'next_booking', (select jsonb_build_object('id', id, 'day', day, 'time', start_time, 'services', services_text)
                       from public.appointments where client_phone = p_phone and status = 'booked' and day >= public.today_ist()
                       order by day, start_time limit 1)
    ) end
    from (select 1) one left join public.clients c on c.phone = p_phone
  ) end
$$;

-- ============================================================
-- 3. Edited bills in the Google Sheet
-- ============================================================

-- The Daily log says who edited a bill and when, with the bill before and after in two new columns at the end.
do $do$
declare
  v_def text := pg_get_functiondef('public.sheet_feed(text)'::regprocedure);
  r record;
begin
  for r in select * from (values
    ($a$|| pm.void_reason else 'OK' end)$a$, $b$|| pm.void_reason else 'OK' end, null, null)$b$),
    ($a$|| u.void_reason else 'OK' end)$a$, $b$|| u.void_reason else 'OK' end, null, null)$b$),
    ($a$|| a.void_reason else 'OK' end)$a$, $b$|| a.void_reason else 'OK' end, null, null)$b$),
    ($a$|| v.void_reason else 'OK' end)$a$, $b$|| v.void_reason else coalesce(ed.who, 'OK') end, ed.before, ed.after)$b$),
    ($a$'Receipt no', 'Entered by', 'Status')$a$, $b$'Receipt no', 'Entered by', 'Status', 'Before edit', 'After edit')$b$),
    ($a$from visits v left join profiles cb on cb.id = v.created_by$a$, $b$from visits v left join profiles cb on cb.id = v.created_by
      left join lateral (
        select string_agg('Edited by ' || coalesce(ep.display_name, '?') || ', ' || to_char(e.edited_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), chr(10) order by e.edited_at) as who,
          string_agg(e.before, chr(10) order by e.edited_at) as before, string_agg(e.after, chr(10) order by e.edited_at) as after
        from visit_edits e left join profiles ep on ep.id = e.edited_by where e.visit_id = v.id) ed on true$b$)
  ) x(old, new) loop
    if position(r.old in v_def) = 0 then raise exception 'sheet_feed has changed: %', r.old; end if;
    v_def := replace(v_def, r.old, r.new);
  end loop;
  execute v_def;
end $do$;
