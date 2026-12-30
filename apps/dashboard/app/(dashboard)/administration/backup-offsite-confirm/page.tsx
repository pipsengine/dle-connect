import { Suspense } from 'react';
import BackupOffsiteConfirmClient from './BackupOffsiteConfirmClient';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Confirm Backup Off-Server Status',
};

export default function BackupOffsiteConfirmPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm font-bold text-slate-600">Loading backup confirmation...</div>}>
      <BackupOffsiteConfirmClient />
    </Suspense>
  );
}
