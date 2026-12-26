import { uiText } from '../i18n/messages.js';
import { useCallback, useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ScatterView, scatterEntry } from '@rho-workspace/plugin-charts/ui';
import type { UiContribution, UiViewProps } from '../../src/ui-contract.js';
import { publishFigure } from '../figure-link.js';
import { sharedSelection } from './selection.js';
function Scatter(props: UiViewProps) {
  const toolbar = props.headerTarget && props.active ? (controls: ReactNode) => createPortal(controls, props.headerTarget!, 'scatter-' + props.viewId) : undefined;
  const figureKey = `${props.projectId}:scatter:${props.viewId}`;
  const title = String(props.view.props.title ?? uiText("Scatter"));
  const onSelectPoints = useCallback((info: { entityKey: string; x: string; y: string; points: Array<{ key: string; x: number | null; y: number | null }> }) => {
    if (!info.points.length) {
      publishFigure(figureKey, null);
      return;
    }
    publishFigure(figureKey, {
      figureKey,
      label: title,
      origin: 'scatter',
      layer: 0,
      ref: { path: title },
      keyColumn: info.entityKey,
      columns: [
        { name: info.entityKey, type: 'string' },
        { name: info.x, type: 'number' },
        { name: info.y, type: 'number' },
      ],
      rows: info.points.map((pt, idx) => ({
        __id: pt.key,
        __marks: [`pt:${idx}`],
        [info.entityKey]: pt.key,
        [info.x]: pt.x,
        [info.y]: pt.y,
      })),
      selectedMarks: new Set(info.points.map((_, idx) => `pt:${idx}`)),
      selection: null,
      selectMarks: () => {},
      selectByRows: () => 0,
      clear: () => publishFigure(figureKey, null),
    });
  }, [figureKey, title]);
  useEffect(() => () => publishFigure(figureKey, null), [figureKey]);
  return <ScatterView view={props.view} projectId={props.projectId} client={props.client} toolbar={toolbar}
    selectable={['interaction.selection.set', 'interaction.selection.read'].every(method => props.snapshot.catalog.operations.some(o => o.method === method && o.state === 'available' && o.authorized))}
    selectionScope={props.selectionScope} sharedSelection={sharedSelection(props)} onSelectPoints={onSelectPoints} />;
}
export const entry: UiContribution = { ...scatterEntry, entryVersion: '0.1-draft', packageVersion: '0.4.1', propsSchema: { type: 'object', properties: { title: { type: 'string' }, x: { type: 'string' }, y: { type: 'string' }, keyColumn: { type: 'string' } } }, commands: [], View: Scatter };
