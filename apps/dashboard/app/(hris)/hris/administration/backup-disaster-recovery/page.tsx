import BackupDisasterRecoveryClient from '@/app/(dashboard)/administration/backup-disaster-recovery/BackupDisasterRecoveryClient';
import { readBackupDisasterRecoveryStateSafe } from '@/lib/backup-disaster-recovery-store';
import { enrichBackupDisasterRecoveryState } from '@/lib/backup-disaster-recovery-service';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Backup & Disaster Recovery Centre',
};

export default async function HrisBackupDisasterRecoveryPage() {
  const initialState = await enrichBackupDisasterRecoveryState(await readBackupDisasterRecoveryStateSafe());
  return <BackupDisasterRecoveryClient initialState={initialState} />;
}
