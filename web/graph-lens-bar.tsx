import { useEffect, useState } from 'react';
import type { GraphLensKind } from '../src/graph/coordination-store.js';
import type { GraphTopologyId, GraphTopologyProfile } from '../src/graph/grammar.js';
import { Icon } from './icons.js';
import { uiText } from './i18n/messages.js';

export function lensToTopology(lens: GraphLensKind): GraphTopologyId {
  if (lens === 'swimlane') return 'arcs';
  if (lens === 'hotspot') return 'communities';
  return 'catchment';
}

export function useGraphTopologyState(
  projectId: string,
  profile: GraphTopologyProfile | null,
  hasInitialFocus: boolean,
) {
  const [userTopology, setUserTopology] = useState<GraphTopologyId | null>(null);
  const [prevTopology, setPrevTopology] = useState<GraphTopologyId>('catchment');
  const [focalId, setFocalId] = useState<string | null>(null);
  const [arcsPath, setArcsPath] = useState<string | null>(null);

  useEffect(() => {
    setUserTopology(null);
    setFocalId(null);
    setArcsPath(null);
  }, [projectId]);

  const autoTopology: GraphTopologyId = hasInitialFocus
    ? 'catchment'
    : (profile?.recommendedTopology ?? 'catchment');
  const activeTopology: GraphTopologyId = userTopology ?? autoTopology;
  const isAuto = userTopology === null;

  const chooseTopology = (next: GraphTopologyId) => {
    if (next !== 'radial') setPrevTopology(next);
    setUserTopology(next);
  };
  const chooseLens = (lens: GraphLensKind) => {
    chooseTopology(lensToTopology(lens));
  };
  const focusOrbit = (nodeId: string) => {
    if (activeTopology !== 'radial') setPrevTopology(activeTopology);
    setFocalId(nodeId);
    setUserTopology('radial');
  };
  const exitOrbit = () => {
    setFocalId(null);
    setUserTopology(prevTopology === 'radial' ? 'catchment' : prevTopology);
  };
  const drillArcs = (filePath?: string) => {
    setArcsPath(filePath ?? null);
    setPrevTopology('arcs');
    setUserTopology('arcs');
  };

  return {
    activeTopology,
    autoTopology,
    isAuto,
    focalId,
    arcsPath,
    chooseTopology,
    chooseLens,
    focusOrbit,
    exitOrbit,
    drillArcs,
  };
}

export function GraphTopologyBar({
  activeTopology,
  isAuto,
  profile,
  onSelect,
}: {
  activeTopology: GraphTopologyId;
  isAuto: boolean;
  profile: GraphTopologyProfile | null;
  onSelect: (topology: GraphTopologyId) => void;
}) {
  const conflicts = (profile?.writeConflicts ?? 0) + (profile?.blockedHandoffs ?? 0);
  const scratch = profile?.scratchCount ?? 0;
  const clusters = profile?.communityCount ?? 0;
  const autoTip = profile?.recommendedReason || uiText("Selected automatically from current project structure");

  const autoBadge = isAuto && profile ? (
    <span className="graph-lens-auto" title={autoTip}>
      {uiText("Auto")}
    </span>
  ) : null;

  return (
    <div className="graph-lens-switch" role="tablist" aria-label={uiText("Graph topology")}>
      <button
        type="button"
        role="tab"
        data-graph-topology="catchment"
        data-graph-lens="lineage"
        className={'graph-lens-btn' + (activeTopology === 'catchment' ? ' active' : '')}
        aria-selected={activeTopology === 'catchment'}
        title={uiText("Geomorphology catchment flow: weighted causal rivers from inputs through workstreams to conclusions")}
        onClick={() => onSelect('catchment')}
      >
        <Icon name="workflow" size={13} />
        <span>{uiText("Flow")}</span>
        {activeTopology === 'catchment' && autoBadge}
      </button>
      <button
        type="button"
        role="tab"
        data-graph-topology="ramification"
        className={'graph-lens-btn' + (activeTopology === 'ramification' ? ' active' : '')}
        aria-selected={activeTopology === 'ramification'}
        title={uiText("Ramification tree: separates surviving analytical stems from scratch explorations and discarded attempts")}
        onClick={() => onSelect('ramification')}
      >
        <Icon name="layers" size={13} />
        <span>{uiText("Branches")}</span>
        {scratch > 0 && <b className="graph-lens-badge neutral">{scratch}</b>}
        {activeTopology === 'ramification' && autoBadge}
      </button>
      <button
        type="button"
        role="tab"
        data-graph-topology="communities"
        data-graph-lens="hotspot"
        className={'graph-lens-btn' + (activeTopology === 'communities' ? ' active' : '')}
        aria-selected={activeTopology === 'communities'}
        title={uiText("Community clusters: organic area grouping and scaling circles revealing shared hubs and cross-team bridges")}
        onClick={() => onSelect('communities')}
      >
        <Icon name="graph" size={13} />
        <span>{uiText("Clusters")}</span>
        {clusters >= 2 && <b className="graph-lens-badge neutral">{clusters}</b>}
        {activeTopology === 'communities' && autoBadge}
      </button>
      <button
        type="button"
        role="tab"
        data-graph-topology="arcs"
        data-graph-lens="swimlane"
        className={'graph-lens-btn' + (activeTopology === 'arcs' ? ' active' : '')}
        aria-selected={activeTopology === 'arcs'}
        title={uiText("Temporal arcs & parallel tracks: shared-clock choreography of edits, CAS conflicts, and handoff takeovers")}
        onClick={() => onSelect('arcs')}
      >
        <Icon name="clock" size={13} />
        <span>{uiText("Arcs")}</span>
        {conflicts > 0 && <b className="graph-lens-badge">{conflicts}</b>}
        {activeTopology === 'arcs' && autoBadge}
      </button>
      <button
        type="button"
        role="tab"
        data-graph-topology="radial"
        className={'graph-lens-btn' + (activeTopology === 'radial' ? ' active' : '')}
        aria-selected={activeTopology === 'radial'}
        title={uiText("Radial impact orbit: upstream causes and 2-hop downstream blast radius around a focused node")}
        onClick={() => onSelect('radial')}
      >
        <Icon name="spark" size={13} />
        <span>{uiText("Orbit")}</span>
        {activeTopology === 'radial' && autoBadge}
      </button>
    </div>
  );
}
