import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { type ServiceCall, type ServicePorts } from '../context.js';

const isLocalOwner = (principalId: string) => principalId === 'operator' || principalId === localBrowserId;

export async function listLayoutTemplates(this: ServicePorts, { b }: ServiceCall): Promise<unknown> {
  return this.layoutTemplates.list(b?.includeMarkets !== false);
}

export async function manageLayoutTemplates(this: ServicePorts, { principal, b }: ServiceCall): Promise<unknown> {
  const action = b?.action;
  if (action === 'setDefault' || action === 'delete') {
    requireThat(
      isLocalOwner(principal.id),
      'scope',
      'Changing the default workspace layout or deleting personal templates belongs to the person at this machine.',
    );
  }
  if (action === 'save') return this.layoutTemplates.save(b.template, !!b.overwrite);
  if (action === 'clone') return this.layoutTemplates.clone(b.sourceId, { newId: b.newId, name: b.name });
  if (action === 'delete') return this.layoutTemplates.remove(b.id);
  if (action === 'setDefault') return this.layoutTemplates.setDefault(b.defaultTemplateId, b.autoApplyDefault);
  if (action === 'export') return this.layoutTemplates.exportTemplate(b.id);
  if (action === 'import') return this.layoutTemplates.importTemplate(b.raw, { newId: b.newId, overwrite: !!b.overwrite });
  requireThat(false, 'invalid', 'Unknown layout template action.');
}

export async function manageLayoutTemplateMarkets(this: ServicePorts, { principal, b }: ServiceCall): Promise<unknown> {
  requireThat(
    isLocalOwner(principal.id),
    'scope',
    'Layout gallery management belongs to the person at this machine.',
  );
  return this.layoutTemplates.changeMarket(b);
}
