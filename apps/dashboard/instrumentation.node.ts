/**
 * Node.js-only startup hooks. Keep this file free of Edge imports.
 * Loaded exclusively from instrumentation.ts when NEXT_RUNTIME === 'nodejs'.
 */
export async function registerNodeInstrumentation() {
  const { ensureBackupSchedulerStarted } = await import('@/lib/backup-scheduler');
  ensureBackupSchedulerStarted();
  const { ensurePaymentReminderSchedulerStarted } = await import('@/lib/finance-intelligence/payment-approval-reminder-scheduler');
  ensurePaymentReminderSchedulerStarted();
  const { ensurePayrollReminderSchedulerStarted } = await import('@/lib/payroll-approval-reminder-scheduler');
  ensurePayrollReminderSchedulerStarted();
  const { ensureCelebrationSchedulerStarted } = await import('@/lib/celebration-scheduler');
  ensureCelebrationSchedulerStarted();
  const { ensureTenderDeadlineSchedulerStarted } = await import('@/lib/commercial/tender-deadline-scheduler');
  ensureTenderDeadlineSchedulerStarted();
  const { ensureFrontDeskDeadlineSchedulerStarted } = await import('@/lib/corporate-office/front-desk-deadline-scheduler');
  ensureFrontDeskDeadlineSchedulerStarted();
  const { ensureManHourDailySchedulerStarted } = await import('@/lib/project-man-hours/scheduler');
  ensureManHourDailySchedulerStarted();
  const { ensureDocumentReminderSchedulerStarted } = await import('@/lib/document-management/reminder-scheduler');
  ensureDocumentReminderSchedulerStarted();
  void import('@/lib/payroll-approval-notification-service')
    .then(({ repairPayrollApprovalNotificationPrivacy }) => repairPayrollApprovalNotificationPrivacy())
    .then((result) => {
      if (result.removed || result.stripped) {
        console.info('[instrumentation] Purged leaked payroll approval notifications.', result);
      }
    })
    .catch((error) => console.warn('[instrumentation] Payroll notification privacy repair skipped.', error));
}
