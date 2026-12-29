-- The salon's ready-made video of the day, for the owner to watch and download.
-- A computer sends it through the daily-video function; the last 14 are kept.
-- Files are named by day: 2026-12-30.mp4, and its caption 2026-12-30.txt.
-- (The test database has no storage.)
do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit) values ('videos', 'videos', false, 52428800) on conflict (id) do nothing;
    execute 'create policy "owner sees videos" on storage.objects for select to authenticated using (bucket_id = ''videos'' and public.is_owner())';
  end if;
end $$;
