import path from 'node:path';
import { publicOperation } from '../../requests.js';
import { exitWords } from '../../execution-facts.js';
import { exportRun } from '../../run-export.js';
import { type ServicePorts, type ProjectCall } from '../context.js';
import { authorKind } from '../facts.js';

export async function requirementsCheck(this: ServicePorts, { b, p }: ProjectCall) {
  return this.plugins.need('requirements').checkRequirements(p.root, b.requirements, this.bridge.rscript);
}

export async function requirementsPrepare(this: ServicePorts, { principal, b, requests }: ProjectCall) {
  return publicOperation(await requests.submit(principal, b, true));
}

export async function actionSubmit(this: ServicePorts, { principal, b, requests }: ProjectCall) {
  return publicOperation(await requests.submit(principal, b));
}

export async function actionLookup(this: ServicePorts, { principal, b, requests }: ProjectCall) {
  return publicOperation(await requests.lookup(principal, b.operationId, true));
}

export async function actionObserve(this: ServicePorts, { principal, b, requests }: ProjectCall) {
  return publicOperation(await requests.observe(principal, b.operationId));
}

export async function actionRetry(this: ServicePorts, { principal, b, requests }: ProjectCall) {
  return publicOperation(await requests.retry(principal, b.operationId));
}

export async function actionCancel(this: ServicePorts, { principal, b, requests }: ProjectCall) {
  return publicOperation(await requests.cancel(principal, b.operationId));
}

export async function actionOutput(this: ServicePorts, { principal, b, requests }: ProjectCall) {
  return requests.output(principal, b.operationId, b.stream, b.offset, b.maxBytes);
}

export async function actionList(this: ServicePorts, { principal, requests }: ProjectCall) {
  return (await requests.list(principal)).map(publicOperation);
}

export async function artifactCheck(this: ServicePorts, { principal, b, p, requests }: ProjectCall) {
  const result = await requests.check(principal, b.operationId);
  await this.emit(p, 'resource.changed', b.operationId);
  return result;
}

export async function actionExport(this: ServicePorts, { principal, b, p, owners, requests }: ProjectCall) {
  const run = await requests.lookup(principal, b.operationId, true),
    files = owners.need('files');
  const exported = await exportRun(p, run, {
    destination: b.destination,
    unsaved: b.unsaved,
    documents: owners.documents,
    resources: await files.list(),
    maxFileBytes: files.limits.maxFileBytes,
    sourceFile: async (relative) => (await files.sourceFile(relative)).file,
    submittedBy: authorKind(run.principal),
    exit: exitWords(run.native?.status?.Finished?.exit),
    projectName: p.name ?? path.basename(p.root),
  });
  await this.emit(p, 'project.files.changed', p.id);
  return exported;
}
