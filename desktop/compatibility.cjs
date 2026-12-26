// The service supplies its own WebUI. Only contracts used across the native
// boundary need to match. Other methods and their revisions can evolve.
const requires = { apiVersion: '2.0', schemaVersion: 2, methods: ['project.list', 'project.open'] };
class IncompatibleService extends Error {}

function checkContract(info, method, contract) {
  const input = contract?.inputSchema, output = contract?.outputSchema;
  const required = input?.required ?? [];
  const accepts = input?.type === 'object' && Array.isArray(required)
    && required.every(key => method === 'project.open' && key === 'path');
  const shape = method === 'project.list' ? output?.type === 'array'
    : input?.properties?.path?.type === 'string' && output?.properties?.id?.type === 'string'
      && Array.isArray(output.required) && output.required.includes('id');
  if (info?.apiVersion !== requires.apiVersion || info.schemaVersion !== requires.schemaVersion
      || contract?.method !== method || !accepts || !shape)
    throw new IncompatibleService('Incompatible Rho contract for ' + method);
}

async function read(origin, method, body) {
  const response = await fetch(origin + '/api/v2/' + method, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  const reply = await response.json().catch(() => null);
  if (!response.ok || reply?.apiVersion !== requires.apiVersion || reply.ok !== true)
    throw new IncompatibleService('Unavailable Rho operation ' + method);
  return reply.value;
}

async function checkService(origin) {
  await Promise.all(requires.methods.map(async method => {
    const info = await read(origin, 'protocol.describe', { method });
    checkContract(info, method, info?.contract);
  }));
}

async function projectList(origin) {
  const value = await read(origin, 'project.list', {});
  if (!Array.isArray(value) || value.some(p => typeof p?.id !== 'string' || !p.id))
    throw new IncompatibleService('Unexpected project list');
  return value;
}

module.exports = { requires, IncompatibleService, checkContract, checkService, projectList };
