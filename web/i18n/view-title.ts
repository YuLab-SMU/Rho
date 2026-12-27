import type { ViewDescription } from '../../src/browser.js';
import { extensionText, uiText } from './messages.js';

// Only Rho's own tool titles have a translated display form. The composition,
// notebook identifier, user paths and titles of document/data views stay intact.
const defaults = {
  'rho.sessions': 'Sessions', 'rho.variables': 'Variables', 'rho.plots': 'Plots', 'rho.flow': 'Data flow',
  'rho.servers': 'Servers', 'rho.files': 'Files', 'rho.agent-activity': 'Agent Activity',
} as const;
const sources = ['Data', 'Code', 'Results & figures', 'Notes', 'Workflows', 'Reports', 'References', 'Environment'] as const;

export function viewTitle(view: Pick<ViewDescription, 'component' | 'props'>) {
  const name = String(view.props.title ?? view.props.label ?? view.component);
  if (view.component === 'rho.extension.html') return extensionText(view.props.pluginId, name);
  if (view.component === 'rho.notebook' && name === 'Project notebook') return uiText("Project notebook");
  const base = view.component === 'rho.notebook' ? 'Notebook' : view.component === 'rho.console' ? 'Terminal' : null;
  if (base && (name === base || (name.startsWith(base) && /^ [1-9]\d*$/.test(name.slice(base.length))))) {
    return uiText(base) + name.slice(base.length);
  }
  const expected = view.component === 'rho.sources' ? sources.find(label => label === name)
    : Object.hasOwn(defaults, view.component) ? defaults[view.component as keyof typeof defaults] : null;
  return expected && name === expected ? uiText(expected) : name;
}
