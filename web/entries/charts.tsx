import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ScatterView, scatterEntry } from '@rho-workspace/plugin-charts/ui';
import type { UiContribution, UiViewProps } from '../../src/ui-contract.js';
import { sharedSelection } from './selection.js';
function Scatter(props: UiViewProps) {
  const toolbar = props.headerTarget && props.active ? (controls: ReactNode) => createPortal(controls, props.headerTarget!, 'scatter-' + props.viewId) : undefined;
  return <ScatterView view={props.view} projectId={props.projectId} client={props.client} toolbar={toolbar}
    selectable={['interaction.selection.set', 'interaction.selection.read'].every(method => props.snapshot.catalog.operations.some(o => o.method === method && o.state === 'available' && o.authorized))}
    selectionScope={props.selectionScope} sharedSelection={sharedSelection(props)} />;
}
export const entry: UiContribution = { ...scatterEntry, entryVersion: '0.1-draft', packageVersion: '0.4.0', propsSchema: { type: 'object', properties: { title: { type: 'string' }, x: { type: 'string' }, y: { type: 'string' } } }, commands: [], View: Scatter };
