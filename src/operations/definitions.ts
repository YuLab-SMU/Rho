import { action } from './rules/action.js';
import { agent } from './rules/agent.js';
import { annotation } from './rules/annotation.js';
import { binding } from './rules/binding.js';
import { capability } from './rules/capability.js';
import { capture } from './rules/capture.js';
import { composition } from './rules/composition.js';
import { console } from './rules/console.js';
import { context } from './rules/context.js';
import { conversation } from './rules/conversation.js';
import { data } from './rules/data.js';
import { document } from './rules/document.js';
import { evidence } from './rules/evidence.js';
import { extension } from './rules/extension.js';
import { feedback } from './rules/feedback.js';
import { figure } from './rules/figure.js';
import { graph } from './rules/graph.js';
import { interaction } from './rules/interaction.js';
import { kernel } from './rules/kernel.js';
import { notes } from './rules/notes.js';
import { observation } from './rules/observation.js';
import { project } from './rules/project.js';
import { protocol } from './rules/protocol.js';
import { resource } from './rules/resource.js';
import { session } from './rules/session.js';
import { skills } from './rules/skills.js';
import { task } from './rules/task.js';
import { workspace } from './rules/workspace.js';
import type { RhoMethod } from '../contracts/contract.generated.js';
import type { OperationDeclaration } from '@rho-workspace/plugin-contracts';
import type { handlers } from './handlers.js';

// Grant issuance is independent of the caller and resource conditions in each handler.
export interface OperationRule extends Pick<OperationDeclaration, 'effect'> {
  handler: keyof typeof handlers;
  stage: 'service' | 'project' | 'contract' | 'selection' | 'available';
  agent: 'default' | 'explicit' | 'never';
  local: boolean;
  paired: boolean;
  operator: boolean;
  queue: 'service' | 'project' | 'owner' | 'compute' | 'direct';
  // Only for the metadata layout. Observations never reconcile or record
  // acknowledgements. Batched handlers have no intervening external effects.
  records?: 'observe' | 'batch';
  activity: boolean;
  events: readonly string[];
}

export const operationRules = {
  ...action,
  ...agent,
  ...annotation,
  ...binding,
  ...capability,
  ...capture,
  ...composition,
  ...console,
  ...context,
  ...conversation,
  ...data,
  ...document,
  ...evidence,
  ...extension,
  ...feedback,
  ...figure,
  ...graph,
  ...interaction,
  ...kernel,
  ...notes,
  ...observation,
  ...project,
  ...protocol,
  ...resource,
  ...session,
  ...skills,
  ...task,
  ...workspace,
} satisfies Record<RhoMethod, OperationRule>;

export function operationRule(name: string): OperationRule | undefined {
  return Object.hasOwn(operationRules, name) ? operationRules[name as RhoMethod] : undefined;
}
export function grantedMethods(role: 'operator' | 'local' | 'paired') {
  return Object.keys(operationRules).filter(m => operationRule(m)![role]);
}
export const isReadOnlyApiMethod = (method: string) => operationRule(method)?.effect === 'read';
export function checkDefinitions(methods: string[], events: readonly string[]) {
  for (const name of methods) {
    const rule = operationRule(name);
    if (!rule) throw Error('Missing operation definition for ' + name);
    if (rule.records === 'observe' && (rule.effect !== 'read' || rule.events.length || rule.queue !== 'project'))
      throw Error('Unsafe concurrent observation ' + name);
    if (rule.records === 'batch' && rule.queue !== 'project') throw Error('Expected a project handler for ' + name);
    for (const event of rule.events) if (!events.includes(event)) throw Error('Unknown event ' + event + ' on ' + name);
  }
  for (const name of Object.keys(operationRules)) if (!methods.includes(name)) throw Error('Unknown operation definition for ' + name);
}
