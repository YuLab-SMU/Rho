import { readFileSync } from 'node:fs';
import { parseSkillFile, digest, type SkillDeclaration } from '@rho-workspace/plugin-contracts';

const readSkillFile = (url: URL) => parseSkillFile(url.href, readFileSync(url, 'utf8'));
const content = readSkillFile(new URL('../skills/rho/operations/rho-clear-writing/SKILL.md', import.meta.url)).body;

export const clearWritingSkill: SkillDeclaration = {
  id: 'rho.clear-writing',
  version: '1.0',
  content,
  digest: digest(content),
  intent: 'Write and tighten project-notes.md entries, analytical summaries, and scientific prose without AI filler while locking numbers, paths, and causal boundaries.',
  requires: ['notes.append'],
  example: {
    method: 'notes.append',
    input: {
      changeId: 'milestone-1',
      title: 'Differential expression results',
      sections: {
        keyResults: '- 142 genes pass FDR < 0.05 ([results/de-volcano.png](results/de-volcano.png), [N=142, filter=FDR<0.05 & |log2FC|>=1]).',
        files: '- [results/de-volcano.png](results/de-volcano.png)\n- [results/de-genes.csv](results/de-genes.csv)',
      },
    },
  },
  failureRecipes: [
    { kind: 'invalid', message: 'Notes entry exceeded line budget or malformed section.', next: 'Keep notes.append <= 30 lines, omit empty sections, and keep one level-2 heading per session.' },
    { kind: 'stale', message: 'Skill content digest changed.', next: 'Read skill.read again for rho.clear-writing and apply the current text.' },
  ],
  verify: {
    command: 'npm run test:clear-writing',
    description: 'Verifies rho.clear-writing is discoverable via capability catalog and notes.append mechanical warnings enforce clean notes boundaries.',
  },
};
