import type { IconName } from './icons.js';
import type { SourceItem, SourceRow } from './sources.js';
import { uiText } from './i18n/messages.js';

export function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return (value < 10 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)) + ' ' + units[unit];
}

export const sourceNames = { data: 'Data', code: 'Code', results: 'Results & figures', notes: 'Notes', workflows: 'Workflows', reports: 'Reports', references: 'References', environment: 'Environment' } as const;

export const sourceLabels: Record<SourceRow, string> = { get data() { return uiText("Data"); }, get code() { return uiText("Code"); }, get results() { return uiText("Results & figures"); }, get notes() { return uiText("Notes"); }, get workflows() { return uiText("Workflows"); }, get reports() { return uiText("Reports"); }, get references() { return uiText("References"); }, get environment() { return uiText("Environment"); } };

export const fileIcon = (item: Pick<SourceItem, 'category'>): IconName => item.category === 'figures' ? 'image' : item.category === 'code' ? 'code' : item.category === 'notes' ? 'document' : item.category ? 'table' : 'file';
