import type { SkillDeclaration } from '@rho-workspace/plugin-contracts';

/**
 * Metadata shared by every immutable Skill served by the selected application.
 * The body remains owned by its package. These fields tell a caller which
 * namespace it is in and which discovery path can deliver it.
 */
export interface ServedOperationSkill extends SkillDeclaration {
  owner: string;
  name: string;
  kind: 'operation';
  mutable: false;
  source: string;
  access: {
    list: string[];
    read: string[];
  };
}

export function skillFileName(id: string): string {
  return id.replaceAll('.', '-');
}

export function servedOperationSkill(skill: SkillDeclaration, owner: string): ServedOperationSkill {
  const name = skillFileName(skill.id);
  return {
    ...skill,
    owner,
    name,
    kind: 'operation',
    mutable: false,
    source: owner === 'rho' ? `skills/rho/operations/${name}/SKILL.md` : `plugin:${owner}/skills/${name}/SKILL.md`,
    access: {
      list: ['skill.list', 'rho_index'],
      read: ['skill.read', 'rho_resolve'],
    },
  };
}
