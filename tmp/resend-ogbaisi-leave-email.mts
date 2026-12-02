/**
 * Resend line-manager approval email for Christian Ogbaisi (P0146).
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json tmp/resend-ogbaisi-leave-email.mts
 */
import fs from 'node:fs';
import path from 'node:path';

const loadEnvFile = (filePath: string) => {
  if (!fs.existsSync(filePath)) return;
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim().replace(/^\uFEFF/, '');
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
};

const repoRoot = path.resolve('F:/Dorman-Long/dle-connect');
for (const rel of [
  'apps/dashboard/.env.local',
  'apps/dashboard/.env',
  '.env',
  'deployment/iis/site/.env',
  'deployment/iis/site/apps/dashboard/.env',
]) {
  loadEnvFile(path.join(repoRoot, rel));
}

// Live ESS leave store for this server.
process.env.DLE_HRIS_DATA_DIR = 'C:\\ProgramData\\DLE-Connect\\hris';
process.env.PROGRAMDATA = process.env.PROGRAMDATA || 'C:\\ProgramData';

const { retryLeaveManagerNotification } = await import('../apps/dashboard/lib/leave-workflow-service');

const requestId = 'ess-1796142171227-fox01j';
const baseUrl = process.env.DLE_PUBLIC_APP_URL || 'https://dleconnect.dormanlongeng.com:1432';

console.log('Resending leave approval email', { requestId, baseUrl, hris: process.env.DLE_HRIS_DATA_DIR });

try {
  const delivery = await retryLeaveManagerNotification({
    requestId,
    actorName: 'DLE Support (manual resend)',
    baseUrl,
  });
  console.log(JSON.stringify({ ok: true, delivery }, null, 2));
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  }, null, 2));
  process.exitCode = 1;
}
