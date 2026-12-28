-- Offers: every one is different, so each has its own settings. What it includes
-- (from the menu, or in her own words), the price if it has one, how clients pay,
-- its dates and its rules. Then which clients are on it, what each has had, and
-- what each has paid. The money is still taken with a normal bill: what is noted
-- here never changes the day's total.

create table public.offers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  -- Null = no fixed price, such as a discount.
  price integer check (price >= 0),
  -- All at the start, a part at each visit, or any other way (told in details).
  pay text not null default 'start' check (pay in ('start', 'visits', 'other')),
  -- Its rules in her own words. Shown on the page as written.
  details text check (length(details) <= 1000),
  starts_on date not null default public.today_ist(),
  -- The last day a client can join. Null = until it is stopped.
  ends_on date,
  -- How long a client has to use it. Null = no limit.
  valid_days integer check (valid_days between 1 and 1000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check (ends_on is null or ends_on >= starts_on)
);

create table public.offer_items (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references public.offers (id) on delete cascade,
  -- One or the other: a service on the menu, or anything else in words.
  service_id uuid references public.services (id),
  label text check (length(trim(label)) between 1 and 100),
  qty integer not null check (qty between 1 and 100),
  sort integer not null default 0,
  check (num_nonnulls(service_id, label) = 1)
);
create index on public.offer_items (offer_id);

create table public.client_offers (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references public.offers (id),
  client_phone text not null check (client_phone ~ '^[6-9][0-9]{9}$'),
  client_name text not null check (length(trim(client_name)) > 0),
  -- Copied when she joined, like her services below.
  price integer check (price >= 0),
  pay text not null,
  details text,
  joined_on date not null default public.today_ist(),
  valid_till date,
  cancelled boolean not null default false,
  created_by uuid default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now()
);
create index on public.client_offers (offer_id);
create index on public.client_offers (client_phone);

-- What she was promised, copied when she joined: changing the offer later
-- doesn't change it for her.
create table public.client_offer_items (
  id uuid primary key default gen_random_uuid(),
  client_offer_id uuid not null references public.client_offers (id) on delete cascade,
  service_id uuid references public.services (id),
  label text,
  qty integer not null check (qty > 0),
  sort integer not null default 0,
  check (num_nonnulls(service_id, label) = 1)
);
create index on public.client_offer_items (client_offer_id);

create table public.client_offer_uses (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.client_offer_items (id) on delete cascade,
  done_on date not null default public.today_ist(),
  staff_id uuid not null references public.profiles (id),
  voided boolean not null default false,
  created_by uuid default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now()
);
create index on public.client_offer_uses (item_id);

create table public.client_offer_payments (
  id uuid primary key default gen_random_uuid(),
  client_offer_id uuid not null references public.client_offers (id) on delete cascade,
  amount integer not null check (amount > 0),
  paid_on date not null default public.today_ist(),
  voided boolean not null default false,
  created_by uuid default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now()
);
create index on public.client_offer_payments (client_offer_id);

-- Read by the owner. Staff read through offers_board(), and every change goes
-- through the functions below.
do $$
declare t text;
begin
  foreach t in array array['offers', 'offer_items', 'client_offers', 'client_offer_items', 'client_offer_uses', 'client_offer_payments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_owner())', t || '_owner_read', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
  foreach t in array array['offers', 'client_offers', 'client_offer_uses', 'client_offer_payments'] loop
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I
       for each row execute function public.audit_row()', t);
  end loop;
end $$;

/* Owner: a new offer, or changes to one. Clients already on it keep what they joined for. */
create function public.save_offer(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p ->> 'id', '')::uuid;
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  if nullif(trim(p ->> 'name'), '') is null then raise exception 'Please enter a name.'; end if;
  if jsonb_typeof(p -> 'items') is distinct from 'array' or jsonb_array_length(p -> 'items') = 0 then
    raise exception 'Add at least one thing the offer includes.';
  end if;
  if v_id is null then
    insert into offers (name, price, pay, details, ends_on, valid_days)
    values (trim(p ->> 'name'), (p ->> 'price')::int, coalesce(p ->> 'pay', 'start'), nullif(trim(p ->> 'details'), ''), (p ->> 'ends_on')::date, (p ->> 'valid_days')::int)
    returning id into v_id;
  else
    update offers set name = trim(p ->> 'name'), price = (p ->> 'price')::int,
      pay = coalesce(p ->> 'pay', pay), details = nullif(trim(p ->> 'details'), ''), ends_on = (p ->> 'ends_on')::date,
      valid_days = (p ->> 'valid_days')::int, active = coalesce((p ->> 'active')::boolean, active)
    where id = v_id;
    if not found then raise exception 'This offer no longer exists.'; end if;
    delete from offer_items where offer_id = v_id;
  end if;
  insert into offer_items (offer_id, service_id, label, qty, sort)
  select v_id, (x ->> 'service_id')::uuid, trim(x ->> 'label'), (x ->> 'qty')::int, n
  from jsonb_array_elements(p -> 'items') with ordinality e(x, n);
  return v_id;
end $$;

create function public.join_offer(p_offer uuid, p_phone text, p_name text, p_price integer default null, p_paid integer default 0) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  o offers;
  v_id uuid;
begin
  if not (public.is_owner() or public.is_staff()) then raise exception 'Not allowed.'; end if;
  -- One at a time for each offer, so two quick taps can't add her twice.
  select * into o from offers where id = p_offer for update;
  if not found or not o.active or o.starts_on > public.today_ist() or o.ends_on < public.today_ist() then
    raise exception 'This offer is not running now.';
  end if;
  if p_price is not null and p_price is distinct from o.price and not public.is_owner() then
    raise exception 'Only the owner can change the price.';
  end if;
  if exists (select 1 from offer_board_rows() r where r.offer_id = p_offer and r.client_phone = p_phone and r.state = 'going') then
    raise exception 'This client is already on this offer.';
  end if;
  insert into client_offers (offer_id, client_phone, client_name, price, pay, details, valid_till)
  values (o.id, p_phone, trim(p_name), coalesce(p_price, o.price), o.pay, o.details, public.today_ist() + o.valid_days)
  returning id into v_id;
  insert into client_offer_items (client_offer_id, service_id, label, qty, sort)
  select v_id, service_id, label, qty, sort from offer_items where offer_id = o.id;
  if p_paid > 0 then perform public.pay_offer(v_id, p_paid); end if;
  perform public.remember_client(p_phone, p_name);
  return v_id;
end $$;

/* One line for each client on an offer. going, finished, expired or cancelled. Server functions only. */
create function public.offer_board_rows()
returns table (id uuid, offer_id uuid, client_phone text, client_name text, price integer, joined_on date,
               valid_till date, state text, items jsonb, pay text, details text, paid integer, due integer, payments jsonb)
language sql stable security definer set search_path = public as $$
  select c.id, c.offer_id, c.client_phone, coalesce(k.name, c.client_name), c.price, c.joined_on, c.valid_till,
    case when c.cancelled then 'cancelled' when i.used >= i.total then 'finished'
      when c.valid_till < public.today_ist() then 'expired' else 'going' end,
    i.list, c.pay, c.details, m.paid, greatest(c.price - m.paid, 0), m.list
  from client_offers c
  left join clients k on k.phone = c.client_phone
  cross join lateral (
    select sum(x.qty) as total, sum(u.n) as used, jsonb_agg(jsonb_build_object(
      'id', x.id, 'name_en', coalesce(s.name_en, x.label), 'name_hi', coalesce(s.name_hi, x.label), 'qty', x.qty, 'used', u.n, 'uses', u.list) order by x.sort) as list
    from client_offer_items x
    left join services s on s.id = x.service_id
    cross join lateral (
      select count(*)::int as n, coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'done_on', w.done_on,
        'staff', p.display_name) order by w.done_on, w.created_at), '[]') as list
      from client_offer_uses w join profiles p on p.id = w.staff_id
      where w.item_id = x.id and not w.voided
    ) u
    where x.client_offer_id = c.id
  ) i
  cross join lateral (
    select coalesce(sum(y.amount), 0)::int as paid,
      coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'amount', y.amount, 'paid_on', y.paid_on) order by y.paid_on, y.created_at), '[]') as list
    from client_offer_payments y where y.client_offer_id = c.id and not y.voided
  ) m
$$;

create function public.use_offer(p_item uuid, p_staff uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_card uuid;
  v_qty integer;
  v_state text;
  v_id uuid;
begin
  if not (public.is_owner() or public.is_staff()) then raise exception 'Not allowed.'; end if;
  -- Locked, so two phones can't both use the last one.
  select client_offer_id, qty into v_card, v_qty from client_offer_items where id = p_item for update;
  if not found then raise exception 'This offer no longer exists.'; end if;
  select state into v_state from offer_board_rows() where id = v_card;
  -- The owner may still give a service after the last day.
  if v_state in ('cancelled', 'finished') or (v_state = 'expired' and not public.is_owner()) then
    raise exception 'This client''s offer is over.';
  end if;
  if (select count(*) from client_offer_uses where item_id = p_item and not voided) >= v_qty then
    raise exception 'All of these are already done.';
  end if;
  if not exists (select 1 from profiles where id = p_staff and active and (is_staff or is_owner)) then
    raise exception 'Unknown staff member.';
  end if;
  insert into client_offer_uses (item_id, staff_id) values (p_item, p_staff) returning id into v_id;
  return v_id;
end $$;

/* Marked by mistake. Staff can take back their own on the same day. */
create function public.undo_offer_use(p_use uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update client_offer_uses set voided = true
  where id = p_use and not voided
    and (public.is_owner() or (public.is_staff() and created_by = auth.uid() and done_on = public.today_ist()));
  if not found then raise exception 'Not allowed.'; end if;
end $$;

/* Notes what a client has paid towards her offer. The bill takes the money. */
create function public.pay_offer(p_id uuid, p_amount integer) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  c client_offers;
  v_id uuid;
begin
  if not (public.is_owner() or public.is_staff()) then raise exception 'Not allowed.'; end if;
  select * into c from client_offers where id = p_id for update;
  if not found or c.cancelled then raise exception 'This client''s offer is over.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Please enter an amount.'; end if;
  if (select coalesce(sum(amount), 0) from client_offer_payments where client_offer_id = p_id and not voided) + p_amount > c.price then
    raise exception 'That is more than what is left to pay on this offer.';
  end if;
  insert into client_offer_payments (client_offer_id, amount) values (p_id, p_amount) returning id into v_id;
  return v_id;
end $$;

/* Noted by mistake. Same rule as undo_offer_use. */
create function public.undo_offer_payment(p_payment uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update client_offer_payments set voided = true
  where id = p_payment and not voided
    and (public.is_owner() or (public.is_staff() and created_by = auth.uid() and paid_on = public.today_ist()));
  if not found then raise exception 'Not allowed.'; end if;
end $$;

create function public.cancel_client_offer(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Not allowed.'; end if;
  update client_offers set cancelled = true where id = p_id;
end $$;

/* The whole page. Staff see only the end of a client's number. */
create function public.offers_board() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_owner() or public.is_staff()) then raise exception 'Not allowed.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', o.id, 'name', o.name, 'price', o.price, 'pay', o.pay, 'details', o.details, 'starts_on', o.starts_on, 'ends_on', o.ends_on,
      'valid_days', o.valid_days, 'active', o.active,
      'live', o.active and o.starts_on <= public.today_ist() and coalesce(o.ends_on >= public.today_ist(), true),
      'items', (select jsonb_agg(jsonb_build_object('service_id', i.service_id, 'label', i.label,
                  'name_en', coalesce(s.name_en, i.label), 'name_hi', coalesce(s.name_hi, i.label), 'qty', i.qty) order by i.sort)
                from offer_items i left join services s on s.id = i.service_id where i.offer_id = o.id),
      'clients', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.client_name,
          'phone', case when public.is_owner() then r.client_phone end, 'phone_end', right(r.client_phone, 4),
          'price', r.price, 'joined_on', r.joined_on, 'valid_till', r.valid_till, 'state', r.state, 'items', r.items,
          'pay', r.pay, 'details', r.details, 'paid', r.paid, 'due', r.due, 'payments', r.payments)
          order by r.joined_on desc, r.client_name)
        from offer_board_rows() r where r.offer_id = o.id), '[]')
    ) order by o.active desc, o.created_at desc) from offers o), '[]');
end $$;

/* The Offers tab of the records sheet: one row for each service a client has in an offer.
   Her money is on her first row only, so adding up the column is right. */
create function public.sheet_offers() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_array(jsonb_build_array('Offer', 'Client', 'Phone', 'Joined', 'Use before', 'Price', 'Paid', 'To pay', 'Status',
      'Includes', 'Times', 'Done', 'Left', 'Done on', 'Done by', 'Rules'))
    || coalesce(jsonb_agg(jsonb_build_array(o.name, r.client_name, public.sheet_phone(r.client_phone), r.joined_on, r.valid_till,
      case when i.n = 1 then r.price end, case when i.n = 1 then r.paid end,
      case when i.n = 1 and r.state <> 'cancelled' then r.due end,
      case r.state when 'going' then 'Going on' when 'finished' then 'Finished' when 'expired' then 'Time over' else 'Cancelled' end,
      i.x ->> 'name_en', (i.x ->> 'qty')::int, (i.x ->> 'used')::int, (i.x ->> 'qty')::int - (i.x ->> 'used')::int,
      (select string_agg(u ->> 'done_on', ', ') from jsonb_array_elements(i.x -> 'uses') u),
      (select string_agg(distinct u ->> 'staff', ', ') from jsonb_array_elements(i.x -> 'uses') u), r.details)
      order by o.name, r.joined_on desc, r.client_name, i.n), '[]')
  from offer_board_rows() r
  join offers o on o.id = r.offer_id
  cross join lateral jsonb_array_elements(r.items) with ordinality i(x, n)
$$;

revoke execute on function public.save_offer(jsonb), public.join_offer(uuid, text, text, integer, integer), public.use_offer(uuid, uuid),
  public.undo_offer_use(uuid), public.pay_offer(uuid, integer), public.undo_offer_payment(uuid), public.cancel_client_offer(uuid), public.offers_board(),
  public.offer_board_rows(), public.sheet_offers() from public, anon, authenticated;
grant execute on function public.save_offer(jsonb), public.join_offer(uuid, text, text, integer, integer), public.use_offer(uuid, uuid),
  public.undo_offer_use(uuid), public.pay_offer(uuid, integer), public.undo_offer_payment(uuid), public.cancel_client_offer(uuid), public.offers_board() to authenticated, service_role;
grant execute on function public.offer_board_rows(), public.sheet_offers() to service_role;
