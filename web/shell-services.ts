import { uiText } from './i18n/messages.js';
import { createContext, createElement, lazy, Suspense, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { ShellServices } from '../src/ui-contract.js';
import type { Entry } from './project.js';
import type { FigureAsk, FigurePinNote, FigureProps, FigureTableDataset } from '@rho-workspace/plugin-figures/ui';
import { readFile, readImage } from './previews.js';
import { figureRefKey, publishFigure, useFigureTableOpen } from './figure-link.js';
import { useStudioCollab } from './studio-collab.js';
import { rememberPdfPage } from './shell-routes.js';

// Keep heavy Markdown/KaTeX, CodeMirror, Figure and StickyNote modules out of the initial shell
// entry chunk by loading them on demand only when a view actually renders or invokes them.
const LazyAgentMarkdown = lazy(() => import('./markdown.js').then(m => ({ default: m.AgentMarkdown })));
const LazySemanticFigure = lazy(() => import('@rho-workspace/plugin-figures/ui').then(m => ({ default: m.SemanticFigure })));
const LazyStickyNoteComposer = lazy(() => import('./sticky-notes.js').then(m => ({ default: m.StickyNoteComposer })));

function LinkedFigure(props: FigureProps) {
  const { noteNotice } = useStudioCollab();
  const [resolvedRevision, setResolvedRevision] = useState<string | undefined>(props.revision ?? props.file?.revision);
  const key = figureRefKey(props.projectId, {
    ...(props.file ?? { cellId: props.cellId, plot: props.plot }),
    ...(resolvedRevision ? { revision: resolvedRevision } : {}),
  });
  const linkedTableOpen = useFigureTableOpen(key);
  const [inlinePin, setInlinePin] = useState<FigurePinNote | null>(null);
  // Only the media host can place page-aware PDF notes. An explicitly
  // supplied action slot also owns its annotation permission.
  const handlePin = props.onPinNote ?? (props.file?.page || props.renderPinAction ? undefined : setInlinePin);
  const fig = createElement(
    Suspense,
    { fallback: props.fallback ?? null },
    createElement(LazySemanticFigure, {
      ...props,
      linkedTableOpen,
      onResolved: meta => {
        if (meta.revision && /^fr-[a-f0-9]{32}$/.test(meta.revision)) setResolvedRevision(meta.revision);
        props.onResolved?.(meta);
      },
      onPinNote: handlePin,
      onPublish: dataset => publishFigure(dataset?.figureKey ?? key, dataset),
    }),
  );
  if (!inlinePin) return fig;
  return createElement(
    'div',
    { className: 'rho-sticky-layer', style: { height: 'auto' } },
    fig,
    createElement(
      Suspense,
      { fallback: null },
      createElement(LazyStickyNoteComposer, {
        projectId: props.projectId,
        client: props.client as BrowserClient,
        anchor: {
          kind: 'figure',
          figure: inlinePin.figure,
          ...(inlinePin.layer !== undefined ? { layer: inlinePin.layer } : {}),
          marks: inlinePin.marks,
          ...(inlinePin.entities ? { entities: inlinePin.entities } : {}),
          label: inlinePin.label,
        },
        anchorLabel: inlinePin.label,
        spot: null,
        onCreated: (_, handoff) => {
          setInlinePin(null);
          // Inline plots don't open a floating card to show the outcome.
          if (handoff?.mode === 'failed') noteNotice(props.projectId, handoff.message);
          if (handoff?.mode === 'copied') noteNotice(props.projectId, uiText("Note saved. Paste the copied prompt into your Agent conversation."));
        },
        onCancel: () => setInlinePin(null),
      }),
    ),
  );
}

// The services the shell gives every view on the project screen (see ShellServices).
export const ShellContext = createContext<ShellServices | undefined>(undefined);
// Read through `current` so the services stay one object while the project changes.
export function shellServices(
  client: BrowserClient,
  current: () => { snapshot: WorkspaceSnapshot | null; files: Entry[]; notes?: string },
  openPath: (path: string, options?: { page?: number }) => void,
  openReview?: ShellServices['openReview'],
  askFigure?: (ask: FigureAsk) => void,
  openFigureTable?: (dataset: FigureTableDataset) => void,
  compareStaleClaim?: ShellServices['compareStaleClaim'],
  draftAgent?: ShellServices['draftAgent'],
  openFileHistory?: ShellServices['openFileHistory'],
): ShellServices {
  // Retain only the 64 most recently read locations. Older documents reopen at the top.
  const positions = new Map<string, number>();
  return {
    readingPosition(key, top) {
      if (top !== undefined && Number.isFinite(top) && top >= 0) {
        positions.delete(key);
        positions.set(key, top);
        if (positions.size > 64) positions.delete(positions.keys().next().value!);
      }
      return positions.get(key) ?? 0;
    },
    // A page that does not say who kept a selection (the answer board, a file) names them as the
    // Notebook does: you, or the Agent of the conversation whose principal it is.
    figure: slot => createElement(LinkedFigure, { author: by => {
      if (by === 'browser:local') return { name: uiText("You"), mine: true };
      const c = (current().snapshot?.conversations as Array<{ principal?: string | null; client?: string | null }> | undefined)?.find(x => x.principal === by);
      return { name: c?.client === 'codex' ? 'Codex' : c?.client === 'claude-code' ? 'Claude Code' : 'Agent', mine: false };
    }, ...slot, onAsk: askFigure, onOpenTable: openFigureTable }),
    openPath: (path, options) => {
      rememberPdfPage(current().snapshot?.project.id, path, options?.page);
      openPath(path, options);
    }, openReview, compareStaleClaim, openFileHistory, draftAgent,
    ...(draftAgent ? {
      codeAssist: async request => client.call('conversation.code', {
        projectId: request.projectId,
        mode: request.mode,
        language: request.language,
        ...(request.intent ? { intent: request.intent } : {}),
        ...(request.currentCode ? { currentCode: request.currentCode } : {}),
        ...(request.notebook ? { notebook: request.notebook } : {}),
        ...(request.locale ? { locale: request.locale } : {}),
      }),
    } : {}),
    projectFiles: () => current().files,
    projectNotes: () => current().notes ?? '',
    imageUrl(path) {
      const { snapshot, files } = current(), file = files.find(f => f.path === path);
      return snapshot ? readImage(client, snapshot, { path, bytes: file?.bytes ?? null, modifiedAt: file?.modifiedAt ?? null }) : Promise.resolve(null);
    },
    fileBytes(path, maxBytes) {
      const { snapshot, files } = current(), file = files.find(f => f.path === path);
      return snapshot ? readFile(client, snapshot, { path, bytes: file?.bytes ?? null, modifiedAt: file?.modifiedAt ?? null }, maxBytes) : Promise.resolve(null);
    },
    pageFrame: '/frame.html',
    languageExtensions: async path => (await import('./languages.js')).languageExtensions(path),
    highlight: async (code, language) => (await import('./languages.js')).highlight(code, language),
    codeBox: async (parent, options) => (await import('./code-box.js')).codeBox(parent, options),
    markdown: text => createElement(Suspense, { fallback: createElement('p', null, text) }, createElement(LazyAgentMarkdown, { text, streaming: false })),
  };
}
