import { readFileSync } from 'node:fs';
import { parseSkillFile, digest, type SkillDeclaration } from '@rho-workspace/plugin-contracts';

const readSkillFile = (url: URL) => parseSkillFile(url.href, readFileSync(url, 'utf8'));
const content = readSkillFile(new URL('../skills/rho/operations/rho-studio-layout/SKILL.md', import.meta.url)).body;

export const studioLayoutSkill: SkillDeclaration = {
  id: 'rho.studio-layout',
  version: '1.0',
  content,
  digest: digest(content),
  intent: 'Change and recover the person-visible Studio layout without changing project work.',
  requires: ['composition.read', 'composition.put', 'composition.apply', 'composition.undo', 'composition.delete', 'view.close', 'view.protection.set', 'layout.template.list', 'layout.template.manage'],
  example: {
    method: 'composition.apply',
    input: {
      compositionId: 'workspace',
      expectedVersion: 0,
      changeId: 'open-notebook',
      operations: [{ op: 'replace', rootId: 'root', nodes: [{ id: 'root', kind: 'group', children: [] }] }],
    },
  },
  failureRecipes: [
    { kind: 'stale', message: 'The layout changed after it was read.', next: 'Read composition.read again and apply the smallest change against its current version.' },
    { kind: 'condition', message: 'A protected view or active conversation prevents the requested close or delete.', next: 'Keep the protected view or ask the person to release it. Do not delete the project or retry with a new identity.' },
    { kind: 'unavailable', message: 'A view component or its package is unavailable.', next: 'Read the composition availability and the owning plugin descriptor, then preserve the retained reference until the component is available again.' },
  ],
  verify: { command: 'npm run test:studio-layout', description: 'Checks conditional Studio layout changes, deletion and undo while preserving documents and active work.' },
};
