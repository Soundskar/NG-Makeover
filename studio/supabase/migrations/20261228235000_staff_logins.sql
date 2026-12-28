-- The login list: each employee's user ID and PIN, so the owner can look one up.
-- Supabase Auth keeps only a scrambled copy, so the PIN is also kept here.
-- No one can read this table from the app: the manage-staff function hands it to
-- a real owner, and the sheet-feed function to the private login sheet, which has
-- a key of its own. An owner's own password is never kept.

create table public.staff_logins (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  pin text not null,
  set_at timestamptz not null default now()
);
alter table public.staff_logins enable row level security;
revoke all on public.staff_logins from public, anon, authenticated;
grant select, insert, update, delete on public.staff_logins to service_role;

/** Someone made an owner has full access, so their PIN leaves the list. */
create function public.forget_owner_pin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.is_owner then delete from staff_logins where user_id = new.id; end if;
  return new;
end $$;
create trigger forget_owner_pin after update of is_owner on public.profiles
  for each row execute function public.forget_owner_pin();

/** Rows for the login sheet. */
create function public.sheet_logins() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_array(jsonb_build_array('Name', 'User ID', 'Password', 'Work', 'Login', 'Phone', 'Password set on'))
    || coalesce(jsonb_agg(jsonb_build_array(p.display_name, p.username, l.pin,
      concat_ws(', ', case when p.is_staff then 'Salon' end, case when p.is_trainer then 'Academy' end),
      case when not p.active then 'Off' when l.pin is null then 'No password yet' else 'On' end,
      sheet_phone(p.phone), (l.set_at at time zone 'Asia/Kolkata')::date) order by p.active desc, p.display_name), '[]')
  from profiles p left join staff_logins l on l.user_id = p.id
  where not p.is_owner
$$;

revoke execute on function public.sheet_logins(), public.forget_owner_pin() from public, anon, authenticated;
grant execute on function public.sheet_logins() to service_role;
