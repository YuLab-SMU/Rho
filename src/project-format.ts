import fs from 'node:fs/promises';
import { confined, requireThat } from '@rho-workspace/plugin-contracts';

export const upgradeProjectReader = 'This project has records in a format this version cannot read. Upgrade Rho before opening it.';

// The current layout only supports a directory (or no state yet). A regular
// file at this location reserves the project for a newer reader. Its contents
// are untrusted and must never become instructions in a session hook.
export async function checkProjectFormat(root: string) {
  const location = await confined(root, '.rho/rho', true);
  const entry = await fs.lstat(location).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  requireThat(!entry || entry.isDirectory(), 'unavailable', upgradeProjectReader);
}

// Registered folders may have been upgraded while this service was stopped.
// Keep them listed, but skip background recovery until a compatible reader opens them.
export async function recoverableProjects<T extends { root: string }>(projects: T[], check = checkProjectFormat) {
  const compatible: T[] = [];
  for (const project of projects) {
    try {
      await check(project.root);
      compatible.push(project);
    } catch { /* An explicit open reports the condition to the caller. */ }
  }
  return compatible;
}
