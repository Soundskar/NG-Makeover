-- The salon's WhatsApp chats, so the voice assistant can read them out and send
-- her replies. Only the owner can read them. Only the server writes them: what
-- comes in arrives through the whatsapp-in function, what goes out through
-- whatsapp-send. The chats themselves stay in WhatsApp; this is a working copy.

create table public.wa_messages (
  id uuid primary key default gen_random_uuid(),
  /** WhatsApp's own id, so the same message arriving twice is kept once. */
  wa_id text unique,
  /** The id Gupshup gives a message we send. Its later news carries this. */
  gs_id text unique,
  phone text not null check (phone ~ '^\d{8,15}$'),
  name text,
  incoming boolean not null,
  kind text not null default 'text',
  body text not null default '',
  at timestamptz not null default now(),
  status text not null default 'received' check (status in ('received', 'sending', 'unsure', 'sent', 'delivered', 'read', 'failed')),
  problem text,
  sent_by uuid references public.profiles (id)
);
create index wa_messages_at on public.wa_messages (at desc);
create index wa_messages_phone on public.wa_messages (phone, at desc);

alter table public.wa_messages enable row level security;
revoke all on public.wa_messages from public, anon, authenticated;
grant select on public.wa_messages to authenticated;
grant all on public.wa_messages to service_role;
create policy "owner reads chats" on public.wa_messages for select to authenticated using (public.is_owner());

/** News about a message we sent. It can arrive out of order, so it only moves forward. */
create function public.wa_news(p_ids text[], p_status text, p_problem text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from wa_messages where not incoming and (gs_id = any (p_ids) or wa_id = any (p_ids)) limit 1;
  if v_id is null then return false; end if;
  update wa_messages set status = p_status, problem = p_problem
  where id = v_id
    and array_position(array['sending', 'unsure', 'sent', 'delivered', 'read'], status) < coalesce(array_position(array['sending', 'unsure', 'sent', 'delivered', 'read'], p_status), 4);
  return true;
end $$;
revoke execute on function public.wa_news(text[], text, text) from public, anon, authenticated;
grant execute on function public.wa_news(text[], text, text) to service_role;

/** As before, and without the chats: they are private, and WhatsApp keeps them. */
create or replace function public.backup_all() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t record; r jsonb; v_all jsonb := '{}';
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename not in ('staff_logins', 'saved_once', 'wa_messages') order by 1 loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]'') from public.%I x', t.tablename) into r;
    v_all := v_all || jsonb_build_object(t.tablename, r);
  end loop;
  return v_all;
end $$;
