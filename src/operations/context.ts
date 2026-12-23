import type { RhoMethod } from '../contracts/contract.generated.js';
import type { RhoService } from '../server.js';
import type { Principal, Project } from '../state.js';
import type { Capabilities } from '../capabilities.js';
import type { Discovery } from '../discovery.js';
import type { Requests } from '../requests.js';
import type { Workspace } from '../workspace.js';
import type { Interactions } from '../interactions.js';
import type { TaskRouting } from '../task-routing.js';

export type ServicePorts = ReturnType<RhoService['operationPorts']>;
export interface ServiceCall {
  method: RhoMethod;
  // Checked against this operation's published schema before entry.
  b: any;
  principal: Principal;
  contractRef?: string;
}
export interface ProjectCall extends ServiceCall {
  p: Project;
  owners: ReturnType<ServicePorts['plugins']['project']>;
  requests: Requests;
  workspace: Workspace;
  interactions: Interactions;
  routing: TaskRouting;
  capabilities: Capabilities;
  taskMap: import('../task-map.js').TaskMap;
  presentation: import('../presentation.js').Presentation;
  reader?: Discovery;
  selection?: Awaited<ReturnType<Capabilities['state']>>;
}
