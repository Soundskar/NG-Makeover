import { todayIST } from '../../lib/dates';
import { downloadWorkbook } from '../../lib/export';
import { must, supabase } from '../../lib/supabase';
import { TABLES } from './backupTables';

/** Reads a whole table, 1000 rows at a time (Supabase's page size). */
async function readAll(table: string, by: string[]): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let from = 0; ; from += 1000) {
    const rows = must(await by.reduce((q, c) => q.order(c), supabase.from(table).select('*')).range(from, from + 999)) as Record<string, unknown>[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

/** Downloads everything as one Excel file, and remembers when. */
export async function saveBackup(): Promise<void> {
  const sheets = [];
  for (const { name, by } of TABLES) sheets.push({ name, rows: await readAll(name, by) });
  await downloadWorkbook(`ng-studio-backup-${todayIST()}.xlsx`, sheets);
  must(await supabase.from('settings').update({ last_backup_at: new Date().toISOString() }).eq('id', true));
}
