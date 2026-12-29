import { useEffect, useState } from 'react';
import type { GraphLensKind, SceneSignals } from '../src/graph/coordination-store.js';
import { Icon } from './icons.js';
import { uiText } from './i18n/messages.js';

export function useGraphLensState(
  projectId: string,
  sceneSignals: SceneSignals | null,
  hasInitialFocus: boolean,
) {
  const [userLens, setUserLens] = useState<GraphLensKind | null>(null);
  const [swimlanePath, setSwimlanePath] = useState<string | null>(null);

  useEffect(() => {
    setUserLens(null);
    setSwimlanePath(null);
  }, [projectId]);

  const autoLens: GraphLensKind = hasInitialFocus
    ? 'lineage'
    : (sceneSignals?.recommendedLens ?? 'lineage');
  const activeLens: GraphLensKind = userLens ?? autoLens;
  const isAuto = userLens === null;

  const chooseLens = (lens: GraphLensKind) => {
    setUserLens(lens);
  };
  const drillSwimlane = (filePath?: string) => {
    setSwimlanePath(filePath ?? null);
    setUserLens('swimlane');
  };

  return { activeLens, autoLens, isAuto, swimlanePath, setSwimlanePath, chooseLens, drillSwimlane };
}

export function GraphLensBar({
  activeLens,
  isAuto,
  signals,
  onSelect,
}: {
  activeLens: GraphLensKind;
  isAuto: boolean;
  signals: SceneSignals | null;
  onSelect: (lens: GraphLensKind) => void;
}) {
  const conflicts = signals?.writeConflicts ?? 0;
  const blocked = signals?.blockedHandoffs ?? 0;
  const contested = (signals?.contestedFiles ?? []).filter(f => f.conflicts > 0 || f.writes >= 2).length;
  const hasParallelBadge = conflicts > 0 || blocked > 0;
  const autoTip = signals?.recommendedReason || uiText("Selected automatically from current project structure");

  return (
    <div className="graph-lens-switch" role="tablist" aria-label={uiText("Graph view lens")}>
      <button
        type="button"
        role="tab"
        data-graph-lens="swimlane"
        className={'graph-lens-btn' + (activeLens === 'swimlane' ? ' active' : '')}
        aria-selected={activeLens === 'swimlane'}
        title={uiText("Shared-clock parallel timeline showing edits, version conflicts and handoff takeovers")}
        onClick={() => onSelect('swimlane')}
      >
        <Icon name="clock" size={13} />
        <span>{uiText("Swimlane")}</span>
        {hasParallelBadge && <b className="graph-lens-badge">{conflicts + blocked}</b>}
      </button>
      <button
        type="button"
        role="tab"
        data-graph-lens="lineage"
        className={'graph-lens-btn' + (activeLens === 'lineage' ? ' active' : '')}
        aria-selected={activeLens === 'lineage'}
        title={uiText("Causal lineage of inputs, work lines, artifacts and claims")}
        onClick={() => onSelect('lineage')}
      >
        <Icon name="workflow" size={13} />
        <span>{uiText("Flow")}</span>
      </button>
      <button
        type="button"
        role="tab"
        data-graph-lens="hotspot"
        className={'graph-lens-btn' + (activeLens === 'hotspot' ? ' active' : '')}
        aria-selected={activeLens === 'hotspot'}
        title={uiText("Network cluster map highlighting contested files and session communities")}
        onClick={() => onSelect('hotspot')}
      >
        <Icon name="graph" size={13} />
        <span>{uiText("Hotspots")}</span>
        {contested > 0 && <b className="graph-lens-badge neutral">{contested}</b>}
      </button>
      {isAuto && signals && (
        <span className="graph-lens-auto" title={autoTip}>
          {uiText("Auto")}
        </span>
      )}
    </div>
  );
}
