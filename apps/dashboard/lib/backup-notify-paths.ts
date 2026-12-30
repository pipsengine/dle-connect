export const backupTypeFromZipPath = (zipPath: string) => {
  const normalized = zipPath.replace(/\//g, '\\').toLowerCase();
  if (normalized.includes('\\sql\\transactionlogs\\') || /_log_/i.test(normalized)) return '';
  if (normalized.includes('\\combined\\') || /dle_connect_combined_/i.test(normalized)) return 'Combined database and application backup';
  if (normalized.includes('\\sql\\differential\\') || /_diff_/i.test(normalized)) return 'Differential database backup';
  if (normalized.includes('\\sql\\full\\') || /_full_/i.test(normalized)) return 'Full database backup';
  if (normalized.includes('\\applications\\configuration\\')) return 'Configuration backup';
  if (normalized.includes('\\applications\\document\\')) return 'Document repository backup';
  if (normalized.includes('\\applications\\snapshot\\')) return 'System snapshot';
  if (normalized.includes('\\applications\\application\\') || normalized.includes('\\applications\\')) return 'Application backup';
  return 'Backup';
};

export const shouldNotifyBackupZip = (zipPath: string) => Boolean(backupTypeFromZipPath(zipPath) && zipPath.toLowerCase().endsWith('.zip'));
