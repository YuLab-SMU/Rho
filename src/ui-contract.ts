import type { ComponentType, ReactNode } from 'react';
import type { BrowserClient, ViewDescription, WorkspaceSnapshot } from './browser.js';
import type { FormDeclarations, TaskItem, TaskMapState } from './task-frame.js';

// Shared interaction supplied by Rho to every framed body. The actions are the
// same ones the Agent calls; this tab's person is their author.
export interface FrameControls {
  setForm(target: string, form: string, params?: Record<string, unknown>): Promise<void>;
  setSubset(target: string, form: string, subset: unknown): Promise<void>;
  focus(itemId: string | null): Promise<void>;
  pin(target: string, form: string, params?: Record<string, unknown>): Promise<void>;
  unpin(target: string): Promise<void>;
  revert(target: string): Promise<void>;
  accept(target: string, suggestionId: string): Promise<void>;
  dismiss(target: string, suggestionId: string): Promise<void>;
  // Open the view that already shows one exact artifact version. The shell decides
  // where that is; an entry never guesses or creates a view.
  openArtifact(id: string, version: string): Promise<void>;
  // Observation only.
  observe(): TaskMapState;
}
// What an item names as its artifact, resolved by the shell from registered
// resources. An entry reads this instead of the project itself.
export interface NamedArtifact { id: string; version: string; name: string }
export interface FrameContext {
  map: TaskMapState;
  controls: FrameControls;
  // Rho's frame around one item, drawn by that item's own plugin body. The
  // inline form always draws the item's reference, whatever its presentation.
  Card: ComponentType<{ itemId: string; form?: string }>;
  principalId?: string;
  activeViewId?: string;
  // Resolves an item's declared artifact against what is registered right now.
  artifacts?: { of(item: TaskItem): NamedArtifact | null };
}
// Body of one form. Rho draws the header (kind, state, Agent-written title) and
// footer (what is hidden, the declared next step, plugin name) around it.
export interface FrameBodyProps extends FrameContext {
  form: string;
  params: Record<string, unknown>;
  item?: TaskItem;
  // The bound layout view when the body belongs to one.
  view?: UiViewProps;
  // Present when this tab may change how the item is shown. The person becomes
  // the author of the new presentation; the frame shows a failure.
  present?: (params: Record<string, unknown>, form?: string) => void;
  // What the drawn form leaves out once the body has read it, counted from the
  // whole resource. Preferred over the entry's hiddenNote for this form.
  reportHidden?: (note: string) => void;
}

export type ViewRenderState = 'loading' | 'ready' | 'empty' | 'error';

// Draft, not a stable plugin API. Owner entries are selected at build time only.
export interface UiViewProps {
  viewId: string;
  view: ViewDescription;
  projectId: string;
  snapshot: WorkspaceSnapshot;
  client: BrowserClient;
  active: boolean;
  // A shell-owned place in the context panel; null while that panel is closed.
  contextTarget: HTMLElement | null;
  // This tab's principal when known, so authors can be named "You".
  principalId?: string;
  // Shell-owned right side of the view tab bar; plugin supplies its controls.
  headerTarget?: HTMLElement | null;
  // Owner reports real cells, shell attaches exact layout/build/client identity.
  renderObservation?: (evidence: { evidence: 'dom-visible' | 'hidden' | 'unavailable' | 'unmounted'; coverage: any; time: { browserObservedAt: string; performanceNowMs: number; clockDomain: string } }) => Promise<void>;
  // Optional readiness signal for deterministic capture and observation checks.
  onViewState?: (state: ViewRenderState, detail?: string) => void;
  requestFeedback?: () => void;
  // Opens a linked view for this view's exact binding beside it; absent when the layout cannot be written.
  onOpenBeside?: (view: { component: string; version: string; props: Record<string, unknown>; bindings: Record<string, unknown> }) => void;
  // The selection channel the shell assigns (shell-layout.ts selectionScope): views of one
  // table version share it. Without it a view uses a channel of its own id.
  selectionScope?: { kind: 'shared'; id: string };
  // A rendered feedback view always has its draft document: the shell only mounts the
  // entry when the routed configuration names one, and the entry re-checks the binding.
  feedbackConfiguration?: Omit<NonNullable<WorkspaceSnapshot['feedback']>, 'draftDocumentId'> & { draftDocumentId: string };
  // Present when the task map is available; the same frame every plugin uses.
  frame?: FrameContext & { form: string; params: Record<string, unknown>; item?: TaskItem };
  shell?: ShellServices;
}
// What the shell offers any view that shows project content. Each service is optional and
// a view works without it: a link to a project file stays a link, code stays plain.
export interface ShellServices {
  // Open an editable message for this project. Only the person can send it.
  draftAgent?(projectId: string, message: string): void;
  // Ephemeral zero-tool inline Notebook AI code generation and next-step suggestions.
  codeAssist?(request: {
    projectId: string;
    mode: 'generate' | 'suggest';
    language: 'r' | 'python';
    intent?: string;
    currentCode?: string;
    notebook?: string;
    locale?: string;
  }): Promise<{
    mode: 'generate' | 'suggest';
    code?: string;
    explanation?: string;
    suggestions?: Array<{ label: string; intent: string; code: string }>;
    backend: string;
    backendName: string;
    model: string | null;
    durationMs: number;
  }>;
  openReview?(annotationId?: string, anchor?: { kind: 'document'; documentId: string; version: number; from: number; to: number }): void;
  // Shows a project file the way the person's own choice of it would, here or in Studio.
  openPath?(path: string, options?: { page?: number }): void;
  // A URL for the current bytes of a project image, or null when it cannot be shown.
  imageUrl?(path: string): Promise<string | null>;
  // The current bytes of a project file (as a file snapshot), or null when it cannot be read.
  fileBytes?(path: string, maxBytes: number): Promise<Uint8Array | null>;
  // The URL of the frame that shows an HTML page sent to it, sandboxed and without network.
  // Data from the current interactive output only. No operation or permission is implied.
  panelSelection?(selection: unknown): void;
  pageFrame?: string;
  // CodeMirror extensions for a file's language (none when Rho has none for it).
  languageExtensions?(path: string): Promise<unknown[]>;
  // Code highlighted as the named language, as text and spans; null for a language Rho lacks.
  highlight?(code: string, language: string): Promise<DocumentFragment | null>;
  // A box to write code in, made in `parent` with Rho's editor: the language's colours, matching
  // and closing brackets, indentation, undo, and the names `complete` offers for the line up to
  // the cursor (`from` is where the name being typed starts in that line). Shift+Enter, or Enter
  // with Ctrl or Cmd, calls onRun; Escape calls onCancel when the view gives one, and otherwise
  // lets the next Tab leave the box. Tab indents, or offers names after one being typed.
  codeBox?(parent: HTMLElement, options: {
    language: string; value: string; label: string; placeholder?: string; wrap?: boolean; lineNumbers?: boolean; highlightActiveLine?: boolean;
    onChange(value: string): void; onRun?(): void; onCancel?(): boolean | void;
    onEnter?(value: string, cursor: number): boolean;
    onHistory?(direction: 'up' | 'down', value: string, cursor: number): boolean;
    onClear?(): void;
    complete?(line: string): Promise<{ from: number; items: ReadonlyArray<{ label: string; type: string }> } | null>;
  }): Promise<{
    setValue(value: string): void; update(now: { language?: string; label?: string; placeholder?: string; wrap?: boolean }): void;
    // Takes the keyboard, at the end of the code or at a point of the page.
    focus(at?: { x: number; y: number }): void; destroy(): void;
  }>;
  // Markdown read as the Agent panel reads it: prose, lists and code, with no raw HTML.
  markdown?(text: string): ReactNode;
  // Runs code from a view (a script's line) as the person's cell in the live session of its
  // language, on a page that shows the Notebook; absent where the person cannot run code there.
  runCode?(run: { viewId: string; documentId?: string; place?: string; language: 'r' | 'python'; code: string; purpose: string }): Promise<void>;
  // Opens a comparison for a recorded file change surfaced inside Project notes.
  compareStaleClaim?(claim: {
    id: string;
    text: string;
    quote?: { exact?: string };
    fileVersions?: readonly import('./notes-meaning.js').ClaimFileVersion[];
    staleFiles: ReadonlyArray<{ path: string; boundResourceUri?: string | null; latestResourceUri?: string | null }>;
  }): void;
  // Opens a file's version history and provenance inspector in Graph.
  openFileHistory?(path: string): void;
  // Project files currently known to the browser shell (read-only snapshot for sibling table/script lookup).
  projectNotes?(): string;
  // A tab-local viewport position, never document content or persistent state.
  readingPosition?(key: string, top?: number): number;
  projectFiles?(): ReadonlyArray<{ path: string; bytes?: number; modifiedAt?: string }>;
  // Draws a plot whose marks are bound to their rows (the figures plugin), with the picture standing
  // in until it is read; asking about a selection hands it to the Agent panel's next message. The
  // figure is a Notebook cell's plot, or a project file a cell saved it as, named by the SHA-256 of
  // the bytes shown; a file no cell saved with those bytes keeps its picture without a note.
  figure?(slot: {
    onMarkSurface?: (surface: { svg: SVGSVGElement; elements: ReadonlyArray<{ el: Element; marks: string[] }> } | null) => void;
    onResolved?: (meta: { revision: string; occurrenceId?: string; page?: number; pages?: number; cellId?: string; sha256?: string; path?: string }) => void;
    renderPinAction?: (pin: () => void) => ReactNode;
    client: { call(method: string, input: any, signal?: AbortSignal): Promise<any> }; projectId: string; revision?: string; cellId?: string; plot?: number; file?: { path?: string; sha256: string; page?: number; revision?: string }; width?: number; height?: number; label: string;
    name?: string; fit?: boolean; cursor?: number; fallback: ReactNode; author?: (by: string) => { name: string; mine: boolean };
    onPinNote?: (target: { figure: { revision?: string; occurrenceId?: string; cellId?: string; plot?: number; path?: string; sha256?: string; page?: number }; layer?: number; marks: string[]; entities?: { keyColumn: string; values: string[] }; label: string }) => void;
    focusNote?: { marks: string[]; seq: number } | null;
  }): ReactNode;
}
export interface UiContribution {
  entryVersion: '0.1-draft';
  owner: string;
  package: string;
  packageVersion: string;
  component: string;
  componentVersion: string;
  propsSchema: Record<string, unknown>;
  bindings: Record<string, 'document' | 'resource'>;
  requiredOperations: string[];
  commands: { id: string; title: string; operation: string }[];
  selection: ('document-utf16' | 'table-entities')[];
  // The full form inside a layout.
  View: ComponentType<UiViewProps>;
  // Optional object feedback supplied only by the selected Annotations entry.
  TableQuestion?: ComponentType<Pick<UiViewProps, 'projectId' | 'viewId' | 'snapshot' | 'client' | 'principalId' | 'requestFeedback' | 'shell' | 'headerTarget' | 'selectionScope'> & {
    resource: { id: string; version: string };
    onOpenResource?: (ref: { id: string; version: string }) => void;
  }>;
  // Forms this entry can draw, ordered by scale. Without a declaration an entry
  // draws only "full"; Rho's generic body stands in for smaller forms.
  forms?: FormDeclarations;
  Body?: ComponentType<FrameBodyProps>;
  // What the current form and parameters leave out, in the reader's terms.
  hiddenNote?: (form: string, params: Record<string, unknown>, context: { item?: TaskItem; map: TaskMapState }) => string;
  displayName?: string;
}
export interface UiRegistry { readonly entries: readonly UiContribution[] }
