import { requireThat } from '@rho-workspace/plugin-contracts';
import { protocol, operations } from '../../protocol.js';
import { describeProtocol } from '../../protocol-discovery.js';
import { isRhoMethod, readRequest } from '../../contract-runtime.js';
import { type ServicePorts, type ServiceCall } from '../context.js';

export async function protocolDescribe(this: ServicePorts, { principal, b }: ServiceCall) {
  return describeProtocol(protocol, principal.methods, b);
}

export async function protocolValidate(this: ServicePorts, { b }: ServiceCall) {
  const target = String(b.method ?? '');
  requireThat(target !== 'protocol.validate', 'invalid', 'Validate another operation, not this one.');
  requireThat(isRhoMethod(target), 'not_found', `Unknown API operation "${target}".`, { remedy: 'Call protocol.describe for the accepted method names.' });
  // Use the same on-demand validator as the real request.
  const result = readRequest(target, b.body);
  return { method: target, valid: result.ok, problems: result.ok ? [] : result.problems, requires: operations[target].required ?? [] };
}
