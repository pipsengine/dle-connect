import {
  ensureSqlAgentBackupJobsEnabled,
  markBackupPolicyRun,
  resolvePrimaryBackupTarget,
  runApplicationBackup,
  runDleEnterpriseDifferentialBackup,
  runDleEnterpriseFullBackup,
  runDleEnterpriseLogBackup,
} from '@/lib/backup-disaster-recovery-service';
import { readBackupDisasterRecoveryState } from '@/lib/backup-disaster-recovery-store';
import { isPolicyDue, policyKind } from '@/lib/backup-schedule';
import { syncBackupOffsiteNotifications } from '@/lib/backup-notification-service';
import type { BackupPolicy } from '@/lib/backup-disaster-recovery-types';

const ACTOR = 'DLE Backup Scheduler';
const TICK_MS = Number(process.env.DLE_BACKUP_SCHEDULER_INTERVAL_MS || 60_000);

let started = false;
let tickTimer: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;
let lastTickAt: string | null = null;
let lastTickSummary = '';
let startedAt: string | null = null;

const runPolicy = async (policy: BackupPolicy) => {
  const kind = policyKind(policy.type);
  try {
    if (kind === 'full') {
      await runDleEnterpriseFullBackup(ACTOR);
    } else if (kind === 'log') {
      await runDleEnterpriseLogBackup(ACTOR);
    } else if (kind === 'differential') {
      await runDleEnterpriseDifferentialBackup(ACTOR);
    } else if (kind === 'application') {
      await runApplicationBackup(ACTOR, 'application', policy.retention);
    } else if (kind === 'document') {
      await runApplicationBackup(ACTOR, 'document', policy.retention);
    } else if (kind === 'configuration') {
      await runApplicationBackup(ACTOR, 'configuration', policy.retention);
    } else if (kind === 'snapshot') {
      await runApplicationBackup(ACTOR, 'snapshot', policy.retention);
    } else {
      await markBackupPolicyRun(policy.type, policy.schedule, {
        status: 'skipped',
        detail: `Unsupported policy type "${policy.type}".`,
      }, ACTOR);
      return { type: policy.type, status: 'skipped' as const };
    }

    await markBackupPolicyRun(policy.type, policy.schedule, {
      status: 'success',
      detail: `Completed per schedule "${policy.schedule}".`,
    }, ACTOR);
    return { type: policy.type, status: 'success' as const };
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Scheduled backup failed.';
    try {
      await markBackupPolicyRun(policy.type, policy.schedule, { status: 'failed', detail }, ACTOR);
    } catch {
      // ignore secondary state write failures
    }
    return { type: policy.type, status: 'failed' as const, detail };
  }
};

export const getBackupSchedulerStatus = () => ({
  started,
  startedAt,
  tickIntervalMs: TICK_MS,
  lastTickAt,
  lastTickSummary,
  tickInFlight,
  disabled: process.env.DLE_BACKUP_SCHEDULER_DISABLED === '1',
});

export const runBackupSchedulerTick = async (options?: { force?: boolean }) => {
  if (tickInFlight) {
    return { skipped: true, reason: 'Tick already in progress.', results: [] as Array<{ type: string; status: string }> };
  }
  tickInFlight = true;
  lastTickAt = new Date().toISOString();
  try {
    const state = await readBackupDisasterRecoveryState();
    const primary = resolvePrimaryBackupTarget(state);
    if (!primary?.location.trim()) {
      lastTickSummary = 'Primary backup location is not configured. Set Primary Backup path in Backup & Disaster Recovery.';
      return { skipped: true, reason: lastTickSummary, results: [] as Array<{ type: string; status: string }> };
    }

    // Keep SQL Agent database jobs enabled alongside the app scheduler.
    try {
      await ensureSqlAgentBackupJobsEnabled();
    } catch {
      // SQL Agent may be unavailable in some environments; app scheduler still runs.
    }

    try {
      await syncBackupOffsiteNotifications();
    } catch (error) {
      console.error('[backup-scheduler] offsite notification sync failed', error);
    }

    const due = state.backupPolicies.filter((policy) => options?.force || isPolicyDue(policy));
    if (!due.length) {
      const automated = state.backupPolicies.filter((policy) => String(policy.status).toLowerCase() === 'automated').length;
      lastTickSummary = automated
        ? `No automated policies due (${automated} automated). Next check in ${Math.round(TICK_MS / 1000)}s.`
        : 'No Automated policies configured. Set policy Status to Automated.';
      return { skipped: false, reason: lastTickSummary, results: [] as Array<{ type: string; status: string }> };
    }

    const results: Array<{ type: string; status: string; detail?: string }> = [];
    for (const policy of due) {
      // Run policies sequentially to avoid competing BACKUP DATABASE commands.
      results.push(await runPolicy(policy));
    }
    try {
      await syncBackupOffsiteNotifications();
    } catch (error) {
      console.error('[backup-scheduler] offsite notification sync failed', error);
    }
    lastTickSummary = results.map((item) => `${item.type}:${item.status}`).join(', ');
    return { skipped: false, reason: lastTickSummary, results };
  } catch (error) {
    lastTickSummary = error instanceof Error ? error.message : 'Scheduler tick failed.';
    return { skipped: true, reason: lastTickSummary, results: [] as Array<{ type: string; status: string }> };
  } finally {
    tickInFlight = false;
  }
};

export const ensureBackupSchedulerStarted = () => {
  if (process.env.DLE_BACKUP_SCHEDULER_DISABLED === '1') {
    lastTickSummary = 'Scheduler disabled by DLE_BACKUP_SCHEDULER_DISABLED.';
    return getBackupSchedulerStatus();
  }
  if (started) return getBackupSchedulerStatus();

  started = true;
  startedAt = new Date().toISOString();
  void runBackupSchedulerTick();
  tickTimer = setInterval(() => {
    void runBackupSchedulerTick();
  }, TICK_MS);
  // Keep the timer referenced so the Node process does not drop scheduled ticks.
  lastTickSummary = `Scheduler started (interval ${TICK_MS}ms).`;
  return getBackupSchedulerStatus();
};

export const stopBackupScheduler = () => {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
  started = false;
};
