import * as protocol from './handlers/protocol.js';
import * as extension from './handlers/extension.js';
import * as session from './handlers/session.js';
import * as project from './handlers/project.js';
import * as agent from './handlers/agent.js';
import * as graph from './handlers/graph.js';
import * as notes from './handlers/notes.js';
import * as conversation from './handlers/conversation.js';
import * as capability from './handlers/capability.js';
import * as composition from './handlers/composition.js';
import * as resource from './handlers/resource.js';
import * as workspace from './handlers/workspace.js';
import * as task from './handlers/task.js';
import * as action from './handlers/action.js';
import * as evidence from './handlers/evidence.js';
import * as capture from './handlers/capture.js';
import * as data from './handlers/data.js';
import * as interaction from './handlers/interaction.js';
import * as annotation from './handlers/annotation.js';
import * as document from './handlers/document.js';
import * as binding from './handlers/binding.js';
import * as feedback from './handlers/feedback.js';
import * as context from './handlers/context.js';
import * as observation from './handlers/observation.js';
import * as console from './handlers/console.js';
import * as kernel from './handlers/kernel.js';
import * as layout from './handlers/layout.js';
import * as figure from './handlers/figure.js';
import * as skills from './handlers/skills.js';

export const handlers = {
  ...protocol,
  ...extension,
  ...session,
  ...project,
  ...agent,
  ...graph,
  ...notes,
  ...conversation,
  ...capability,
  ...composition,
  ...resource,
  ...workspace,
  ...task,
  ...action,
  ...evidence,
  ...capture,
  ...data,
  ...interaction,
  ...annotation,
  ...document,
  ...binding,
  ...feedback,
  ...context,
  ...observation,
  ...console,
  ...kernel,
  ...layout,
  ...figure,
  ...skills,
};
