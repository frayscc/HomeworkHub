// Ordered so parents are restored before rows with foreign keys. Active
// sessions are deliberately excluded from portable copies.
export const tables = [
  'classes', 'users', 'homework', 'homework_items', 'schema_meta',
  'backup_settings', 'audit_log', 'subject_pins', 'subject_locks'
];
export const snapshotFormat = 'homeworkhub-snapshot-v1';
