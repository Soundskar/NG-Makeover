import { todayIST } from '../../lib/dates';
import { downloadWorkbook } from '../../lib/export';
import { must, supabase } from '../../lib/supabase';

// Every table Mom's business depends on, in a sensible reading order.
const TABLES = [
  'students', 'student_details', 'enrollments', 'enrollment_fees', 'installments', 'payments',
  'attendance', 'module_progress', 'visits', 'visit_lines', 'offers', 'offer_items', 'client_offers', 'client_offer_items', 'client_offer_uses', 'client_offer_payments', 'card_types', 'memberships', 'clients', 'udhaar_collections', 'day_closings',
  'courses', 'course_modules', 'service_categories', 'services', 'time_slots', 'holidays', 'profiles',
  'settings', 'audit_log',
] as const;

/** Reads a whole table, 1000 rows at a time (Supabase's page size). */
async function readAll(table: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let from = 0; ; from += 1000) {
    const rows = must(await supabase.from(table).select('*').range(from, from + 999)) as Record<string, unknown>[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

/** Downloads everything as one Excel file, and remembers when. */
export async function saveBackup(): Promise<void> {
  const sheets = [];
  for (const name of TABLES) sheets.push({ name, rows: await readAll(name) });
  await downloadWorkbook(`ng-studio-backup-${todayIST()}.xlsx`, sheets);
  must(await supabase.from('settings').update({ last_backup_at: new Date().toISOString() }).eq('id', true));
}
