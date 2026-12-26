import { presentationText } from '@rho-workspace/plugin-contracts/ui-language';
import { pluginPresentation as original, type PluginKind } from '../../src/plugin-presentation.js';
import type { CapabilityPlugin } from '../../src/browser.js';
import { getLanguage } from './index.js';

// Localize owner-authored presentation only. Identifiers, versions, tool
// signatures and the groups formed from the original declarations stay put.
export function pluginPresentation(plugin: CapabilityPlugin) {
  const source = original(plugin);
  return {
    ...source,
    displayName: plugin.presentation?.displayName ? presentationText(source.displayName) : source.displayName,
    description: source.description && presentationText(source.description),
    tagline: presentationText(source.tagline),
    category: presentationText(source.category),
    viewNote: presentationText(source.viewNote),
    links: source.links?.map(link => ({ ...link, label: presentationText(link.label) })),
    dependencies: source.dependencies?.map(dep => ({ ...dep, purpose: presentationText(dep.purpose) })),
    examplePrompts: source.examplePrompts.map(presentationText),
  };
}

const kinds: Record<string, string> = {
  'Rho page': 'Rho 页面', 'In other views': '嵌入其他视图', 'Studio view': '工作台视图', 'No view': '无视图',
  'MCP tools': 'MCP 工具', 'MCP server': 'MCP 服务器', Skills: '技能', View: '视图', Operation: '操作', Skill: '技能',
  'Claude Code hook': 'Claude Code 钩子', 'Claude Code skill': 'Claude Code 技能', 'MCP tool': 'MCP 工具', About: '关于',
  'No view of its own; your Agent uses it': '没有独立视图，供 Agent 使用',
  'Operations an Agent calls over the shared Rho MCP connection': 'Agent 通过共享 Rho MCP 连接调用的操作',
  'Instructions an Agent reads before using it': 'Agent 使用前阅读的说明',
  'Native entries for Claude Code sessions Rho starts': 'Rho 启动的 Claude Code 会话的原生入口',
};
export function kindText(label: string) {
  return getLanguage().language === 'zh-CN' && Object.hasOwn(kinds, label) ? kinds[label] : label;
}
export function kindDetail(item: PluginKind) {
  if (getLanguage().language !== 'zh-CN') return item.detail;
  if (item.kind === 'ui') return `浏览器中的 ${item.count} 个视图`;
  if (item.kind === 'page') return presentationText(kindText(item.detail));
  if (item.kind === 'mcp-server') return item.detail.replace('Serves Rho to Agents over ', '提供 Rho 服务的传输方式为 ');
  return kindText(item.detail);
}
