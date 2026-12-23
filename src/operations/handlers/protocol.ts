import { requireThat } from '@rho-workspace/plugin-contracts';
import { protocol, operations } from '../../protocol.js';
import { describeProtocol } from '../../protocol-discovery.js';
import { explainSchema } from '../../contract-runtime.js';
import { type ServicePorts, type ServiceCall } from '../context.js';

export async function protocolDescribe(this: ServicePorts, { principal, b }: ServiceCall) {
  return describeProtocol(protocol, principal.methods, b);
}

export async function protocolValidate(this: ServicePorts, { b }: ServiceCall) {
  const target = String(b.method ?? '');
  requireThat(target !== 'protocol.validate', 'invalid', 'Validate another operation, not this one.');
  const validator = this.validators[target];
  requireThat(validator, 'not_found', `Unknown API operation "${target}".`, { remedy: 'Call protocol.describe for the accepted method names.' });
  const problems = validator(b.body) ? [] : explainSchema(validator.errors);
  return { method: target, valid: problems.length === 0, problems, requires: operations[target].required ?? [] };
}
