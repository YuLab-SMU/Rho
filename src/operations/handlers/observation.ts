import { metadata } from '../../storage/metadata.js';
import { catalogDigest, changedParts, onlyReadActivity } from '../../snapshot-refresh.js';
import { evidenceExportLimits } from '../../evidence-export.js';
import path from 'node:path';
import { publicResource } from '@rho-workspace/plugin-contracts';
import { publicOperation, requestLimits } from '../../requests.js';
import { localBrowserId } from '../../browser-access.js';
import { type ServicePorts, type ProjectCall } from '../context.js';
import { serviceLimits } from '../limits.js';

export async function observationSnapshot(
  this: ServicePorts,
  { principal, b, p, owners, requests, workspace, interactions, routing, capabilities, presentation: displayOwner, taskMap }: ProjectCall,
) {
  // Pin the resume point before gathering facts. Concurrent changes stay
  // eligible for replay even when this request observes only part of them.
  const log = await this.events(p);
  const catalog = await capabilities.catalog(principal);
  const fingerprint = catalogDigest(catalog);
  const reuse = b.knownCatalogDigest === fingerprint;
  const base = { cursor: log.cursor, catalogDigest: fingerprint };
  if (reuse && b.activityAfter !== undefined && onlyReadActivity(log, b.activityAfter)) {
    const activity = await this.projectActivity(p);
    return {
      ...base,
      activity,
      agents: this.agentSummaries(p, activity, principal.id === localBrowserId),
      refresh: 'activity',
      ...(b.includeHost ? { host: await this.bridge.capability(p.root) } : {}),
    };
  }
  const interval = b.after === undefined ? null : changedParts(log, b.after, principal.id);
  const selective = b.after === undefined ? b.parts !== undefined : reuse && !!interval;
  const parts = new Set<string>([...(b.parts ?? []), ...(interval?.parts ?? [])]);
  const wants = (part: string) => !selective || parts.has(part);
  const result: Record<string, unknown> = { ...base };
  if (selective) Object.assign(result, { refresh: 'parts', changes: interval?.changes ?? [] });
  else if (reuse && b.after === undefined) result.refresh = 'workspace';
  if (selective ? parts.has('catalog') : !reuse || b.after !== undefined) result.catalog = catalog;
  if (wants('project')) result.project = p;
  if (wants('agents') || wants('activity')) {
    const activity = await this.projectActivity(p);
    if (wants('activity')) result.activity = activity;
    if (wants('agents')) result.agents = this.agentSummaries(p, activity, principal.id === localBrowserId);
  }
  const issues: string[] = [];
  if (wants('operations') || wants('observationIssues')) {
    const runs = await requests.list(principal, issues);
    if (wants('operations')) result.operations = runs.map(publicOperation);
  }
  if (wants('resources') || wants('observationIssues')) {
    const resources = await owners.retainedResources(issues);
    if (wants('resources')) result.resources = resources.map(publicResource);
  }
  if (wants('observationIssues') && (selective || issues.length)) result.observationIssues = [...new Set(issues)];
  if (wants('documents')) result.documents = await owners.documentSummaries();
  if (wants('compositions')) result.compositions = await workspace.compositions();
  if (wants('feedback')) {
    const configuration = await routing.feedbackConfiguration(),
      route = await routing.read();
    result.feedback = configuration
      ? {
          taskId: route.taskId,
          compositionId: route.compositionId,
          taskVersion: route.version,
          targetBindingId: route.feedbackOwnerBindingId,
          draftDocumentId: configuration.draftDocumentId,
          relatedDocumentId: configuration.relatedDocumentId,
        }
      : null;
  }
  if (wants('presentation')) {
    const route = await routing.read();
    const presentation = displayOwner;
    result.presentation = route
      ? { taskId: route.taskId, pending: (await presentation.state()).pending ?? null, witnesses: await presentation.witnesses() }
      : null;
  }
  if (wants('interactions')) result.interactions = await interactions.list(principal.id);
  if (wants('taskMap')) result.taskMap = await taskMap.read();
  if (wants('annotations')) result.annotations = await owners.retainedAnnotations();
  if (wants('previews')) result.previews = (await owners.agent?.activePreviews()) ?? [];
  if (wants('contexts')) result.contexts = (await owners.agent?.contextStates(principal.id)) ?? [];
  if (wants('conversations')) result.conversations = principal.id === localBrowserId ? await this.conversations.list(p) : [];
  if (wants('selection')) result.selection = await metadata(p).readJson(path.join(await this.dataDir(p), 'selection.json'), null);
  if (wants('bindings'))
    result.bindings = (await metadata(p).readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), [])).filter((x) => x.principal === principal.id);
  if (wants('host')) result.host = await this.bridge.capability(p.root);
  if (wants('limits'))
    result.limits = {
      ...serviceLimits,
      ...this.workGraph.pool.limits,
      ...requestLimits,
      conversations: this.conversations.limits,
      evidence: { ...evidenceExportLimits, ...this.config.evidence },
      documents: owners.documents?.limits ?? {},
      r: this.plugins.optional('r') ? { ...this.plugins.need('r').executionLimits, ...this.config.r } : {},
      resources: { ...owners.files?.limits, ...owners.tables?.limits, ...owners.charts?.limits },
      ...Object.fromEntries(Object.entries(this.config).filter(([, v]) => typeof v === 'number')),
    };
  return result;
}
