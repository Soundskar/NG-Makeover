// Every table Mom's business depends on, in a sensible reading order, each with
// the columns that put its rows in a fixed order (so no row is skipped or read
// twice between pages). A test checks that no table is forgotten.
const BY: Record<string, string[]> = {
  student_details: ['student_id'], enrollment_fees: ['enrollment_id'], attendance: ['enrollment_id', 'day'],
  module_progress: ['enrollment_id', 'module_id'], clients: ['phone'], day_closings: ['day'], holidays: ['day'],
};
export const TABLES = [
  'students', 'student_details', 'enrollments', 'enrollment_fees', 'installments', 'payments',
  'attendance', 'module_progress', 'visits', 'visit_lines', 'visit_edits', 'appointments', 'appointment_advances', 'clients', 'client_followups', 'enquiries',
  'udhaar_collections', 'day_closings', 'offers', 'offer_items', 'client_offers', 'client_offer_items', 'client_offer_uses', 'client_offer_payments',
  'card_types', 'memberships', 'courses', 'course_modules', 'service_categories', 'services', 'time_slots', 'holidays', 'profiles',
  'settings', 'help_requests', 'audit_log',
].map((name) => ({ name, by: BY[name] ?? ['id'] }));
