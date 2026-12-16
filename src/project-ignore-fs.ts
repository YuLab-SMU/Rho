// Node-side loader for project `.gitignore` and `.rhoignore` files.
// Kept separate from `project-ignore.ts` so browser bundles never import `node:fs` or `node:path`.
import fs from 'node:fs/promises';
import path from 'node:path';
import { compileIgnoreRules, createProjectIgnoreMatcher, type IgnoreRule, type ProjectIgnoreMatcher } from './project-ignore.js';

export type { ProjectIgnoreMatcher } from './project-ignore.js';

const MAX_IGNORE_FILE_BYTES = 64 * 1024;

export async function loadProjectIgnoreMatcher(projectRoot: string): Promise<ProjectIgnoreMatcher> {
  const rules: IgnoreRule[] = [];
  for (const filename of ['.gitignore', '.rhoignore']) {
    const full = path.join(projectRoot, filename);
    try {
      const st = await fs.lstat(full);
      if (!st.isFile() || st.size > MAX_IGNORE_FILE_BYTES) continue;
      const text = await fs.readFile(full, 'utf8');
      rules.push(...compileIgnoreRules(text));
    } catch { /* missing or unreadable ignore file */ }
  }
  return createProjectIgnoreMatcher(rules);
}
