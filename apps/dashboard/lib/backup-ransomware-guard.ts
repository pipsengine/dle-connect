import { execFile } from 'node:child_process';
import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const RANSOMWARE_EXTENSIONS = new Set([
  '.encrypted', '.encrypt', '.enc', '.locked', '.locky', '.crypt', '.crypto', '.crypted',
  '.zepto', '.cerber', '.wallet', '.onion', '.aaa', '.abc', '.xyz', '.micro', '.ttt',
  '.xxx', '.vvv', '.ecc', '.ezz', '.exx', '.zzz', '.xyz', '.aaa', '.abc', '.ccc',
  '.vvv', '.ttt', '.micro', '.encrypted', '.cryptolocker', '.cryptowall', '.zepto',
  '.locky', '.odin', '.shit', '.thor', '.aesir', '.zzzzz', '.osiris', '.wallet',
  '.wcry', '.wncry', '.wncryt', '.onion', '.crypted', '.crinf', '.r5a', '.XRNT',
  '.XTBL', '.crypt', '.R16M01D05', '.pzdc', '.good', '.lol!', '.OMG!', '.RDM',
  '.RRK', '.encryptedRSA', '.crjoker', '.EnCiPhErEd', '.LeChiffre', '.keybtc@inbox_com',
  '.0x0', '.bleep', '.1999', '.vault', '.hawk', '.encryptedAES', '.aes256',
]);

const RANSOM_NOTE_PATTERNS = [
  /how[_\s-]?to[_\s-]?decrypt/i,
  /how[_\s-]?to[_\s-]?recover/i,
  /decrypt[_\s-]?instruct/i,
  /recover[_\s-]?files/i,
  /your[_\s-]?files[_\s-]?are[_\s-]?encrypted/i,
  /readme[_\s-]?for[_\s-]?decrypt/i,
  /restore[_\s-]?files/i,
  /_readme\.txt$/i,
  /help_decrypt/i,
  /decrypt_info/i,
];

export type BackupSafetyResult = {
  safe: boolean;
  reason?: string;
  findings: string[];
};

const extensionOf = (filePath: string) => path.win32.extname(filePath).toLowerCase();

export const isRansomwareFileName = (filePath: string) => {
  const name = path.win32.basename(filePath);
  const ext = extensionOf(filePath);
  if (RANSOMWARE_EXTENSIONS.has(ext)) return true;
  if (/\.(zip|bak|trn)\.(encrypted|locked|crypt|enc)$/i.test(name)) return true;
  return RANSOM_NOTE_PATTERNS.some((pattern) => pattern.test(name));
};

const readHeader = async (filePath: string, length = 4) => {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const result = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, result.bytesRead);
  } finally {
    await handle.close();
  }
};

export const hasZipHeader = async (filePath: string) => {
  const header = await readHeader(filePath, 4);
  return header.length >= 2 && header[0] === 0x50 && header[1] === 0x4b;
};

const listZipEntries = async (zipPath: string) => {
  try {
    const { stdout } = await execFileAsync('tar.exe', ['-tf', zipPath], {
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 20 * 1024 * 1024,
    });
    return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch (error) {
    throw new Error(`Backup zip could not be opened: ${zipPath}. ${error instanceof Error ? error.message : ''}`.trim());
  }
};

const walkFiles = async (directory: string, findings: string[], limit = 20000) => {
  let seen = 0;
  const walk = async (current: string) => {
    if (seen >= limit || findings.length >= 20) return;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      findings.push(`Unreadable folder: ${current}. ${error instanceof Error ? error.message : ''}`.trim());
      return;
    }
    for (const entry of entries) {
      if (seen >= limit || findings.length >= 20) return;
      const full = path.win32.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      seen += 1;
      if (isRansomwareFileName(full)) findings.push(`Ransomware marker: ${full}`);
      try {
        await stat(full);
        const handle = await open(full, 'r');
        await handle.close();
      } catch (error) {
        findings.push(`Locked or unreadable file: ${full}. ${error instanceof Error ? error.message : ''}`.trim());
      }
    }
  };
  await walk(directory);
};

export const inspectBackupPath = async (targetPath: string): Promise<BackupSafetyResult> => {
  const findings: string[] = [];
  let info;
  try {
    info = await stat(targetPath);
  } catch (error) {
    return {
      safe: false,
      reason: `Backup path is locked or missing: ${targetPath}`,
      findings: [error instanceof Error ? error.message : 'Path unavailable'],
    };
  }

  if (isRansomwareFileName(targetPath)) {
    findings.push(`Ransomware marker: ${targetPath}`);
  }

  if (info.isDirectory()) {
    await walkFiles(targetPath, findings);
  } else {
    try {
      const handle = await open(targetPath, 'r');
      await handle.close();
    } catch (error) {
      findings.push(`Locked or unreadable file: ${targetPath}. ${error instanceof Error ? error.message : ''}`.trim());
    }
    if (targetPath.toLowerCase().endsWith('.zip')) {
      if (!(await hasZipHeader(targetPath))) {
        findings.push(`File is not a readable zip archive: ${targetPath}`);
      } else {
        try {
          const entries = await listZipEntries(targetPath);
          for (const entry of entries) {
            if (isRansomwareFileName(entry)) findings.push(`Ransomware marker inside zip: ${entry}`);
            if (findings.length >= 20) break;
          }
        } catch (error) {
          findings.push(error instanceof Error ? error.message : `Backup zip could not be opened: ${targetPath}`);
        }
      }
    }
  }

  return findings.length
    ? { safe: false, reason: findings[0], findings }
    : { safe: true, findings: [] };
};

export const assertBackupSafeForUpload = async (paths: string[]) => {
  const findings: string[] = [];
  for (const targetPath of paths.filter(Boolean)) {
    const result = await inspectBackupPath(targetPath);
    findings.push(...result.findings);
    if (findings.length >= 20) break;
  }
  if (findings.length) {
    throw new Error(`Backup upload blocked because ransomware or locked-file checks failed. ${findings[0]}`);
  }
};
