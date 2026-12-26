import { uiText } from '../i18n/messages.js';
import { refreshKey } from '../../src/observation.js';
import { FeedbackComposer, feedbackEntry, TableQuestion } from '@rho-workspace/plugin-annotations/ui';
import type { UiContribution, UiViewProps } from '../../src/ui-contract.js';
function Feedback(props: UiViewProps) {
  if (!props.feedbackConfiguration) return <p>{uiText("This task has no selected feedback entry.")}</p>;
  if ((props.view.bindings.draft as { documentId?: string } | undefined)?.documentId !== props.feedbackConfiguration.draftDocumentId || props.view.props.taskId !== props.feedbackConfiguration.taskId) return <p>{uiText("This feedback view does not match the task's original draft.")}</p>;
  const doc = props.snapshot.documents.find(d => d.id === props.feedbackConfiguration!.draftDocumentId);
  return <FeedbackComposer view={props.view} projectId={props.projectId} client={props.client} active={props.active} principalId={props.principalId} configuration={props.feedbackConfiguration} documentVersion={doc?.version} observationCursor={refreshKey(props.snapshot, 'annotation.changed', 'document.changed', 'resource.changed', 'feedback.changed')} />;
}
const Question: NonNullable<UiContribution['TableQuestion']> = ({ snapshot, requestFeedback, shell, ...props }) => {
  const entry = snapshot.resources.find(r => r.id === props.resource.id && r.version === props.resource.version);
  const keyed = !!(entry?.format && typeof entry.format === 'object' && (entry.format as { key?: unknown }).key);
  const canAsk = keyed && ['document.open', 'document.read', 'document.edit', 'document.undoOwn', 'document.revert', 'document.history', 'document.change.read', 'annotation.create', 'annotation.read', 'context.create', 'interaction.selection.read'].every(method => snapshot.catalog.operations.some(o => o.method === method && o.authorized && o.state === 'available'));
  return <TableQuestion {...props} documents={snapshot.documents} threads={snapshot.annotations} contexts={snapshot.contexts} onRoutedQuestion={keyed ? requestFeedback : undefined} onReview={id => shell?.openReview?.(id)} enabled={canAsk} />;
};
export const entry: UiContribution = { ...feedbackEntry, entryVersion: '0.1-draft', packageVersion: '0.5.1', commands: [], View: Feedback, TableQuestion: Question };
