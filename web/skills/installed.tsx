import { getLanguage } from '../i18n/index.js';
import { uiText } from '../i18n/messages.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { BrowserClient } from '../../src/browser.js';
import type { RhoOutput } from '../../src/contracts/contract.generated.js';
import { when } from '../home.js';
import { Icon } from '../icons.js';
import { AgentMarkdown } from '../markdown.js';
import { size } from '../project.js';
import { failure, skillPath } from '../skills-work.js';
import { AnchoredPopover, easings } from '../ui/index.js';
import { localAgentLabel, type LocalSkillItem } from '../composer-autocomplete.js';
import { buildSkillTree, buildStarterPrompts, downloadSkillMarkdown, skillFileIcon, SkillIconBadge } from '../skill-visuals.js';
import { readSkillMetadata } from '@rho-workspace/plugin-contracts/skill-file';
import { type Summary, SkillFileTree, skillStatus, withoutFrontmatter } from './shared.js';

type LocalRead = RhoOutput<'agent.skills.read'>;

export function InstalledSkillWorkbench({
  client,
  projectId,
  item,
  initialMode,
  initialFile,
  projectMatch,
  onBack,
  onOpenProjectSkill,
  onPath,
  onUseSkill,
}: {
  client: BrowserClient;
  projectId: string;
  item: LocalSkillItem;
  initialMode: 'overview' | 'files';
  initialFile?: string;
  projectMatch?: Summary | null;
  onBack: () => void;
  onOpenProjectSkill?: (name: string) => void;
  onPath?: (path: string) => void;
  onUseSkill?: (name: string) => void;
}) {
  const [mode, setMode] = useState<'overview' | 'files'>(initialMode);
  const [activeFile, setActiveFile] = useState<string>(initialFile ?? 'SKILL.md');
  const [read, setRead] = useState<LocalRead | null>(null);
  const [skillMdBody, setSkillMdBody] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState('');
  const [rawView, setRawView] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);

  const loadFile = (filePath: string) => {
    setLoading(true);
    setProblem('');
    void client.call('agent.skills.read', { projectId, id: item.id, ...(filePath !== 'SKILL.md' ? { file: filePath } : {}) }).then(
      value => {
        setRead(value);
        if (value.activeFile === 'SKILL.md') setSkillMdBody(value.content);
        setLoading(false);
      },
      error => {
        setProblem(failure(error));
        setLoading(false);
      },
    );
  };

  useEffect(() => {
    loadFile(activeFile);
  }, [client, projectId, item.id, activeFile]);

  const files = read?.files ?? [{ path: 'SKILL.md', bytes: item.bytes, kind: 'markdown' as const }];
  const siblingFiles = useMemo(() => {
    const secondary = /^(?:dist|build|out|output|evals)\//i;
    return files
      .filter(f => f.path !== 'SKILL.md')
      .sort((a, b) => {
        const as = secondary.test(a.path) ? 1 : 0;
        const bs = secondary.test(b.path) ? 1 : 0;
        if (as !== bs) return as - bs;
        return a.path.localeCompare(b.path);
      });
  }, [files]);
  const fileCountBadge = `${files.length}${read?.omittedFiles ? '+' : ''}`;
  const treeNodes = useMemo(() => buildSkillTree(files), [files]);
  const prompts = useMemo(
    () => buildStarterPrompts(item.name, item.description, skillMdBody || read?.content, item.defaultPrompt),
    [item.name, item.description, skillMdBody, read?.content, item.defaultPrompt],
  );
  const agentLabels = item.agents.map(localAgentLabel).join(', ');
  const projectStatus = projectMatch ? skillStatus(!!projectMatch.outside, projectMatch.last ?? null) : null;

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <motion.article
      className="skills-detail sw-detail-shell"
      aria-labelledby="skill-title"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: easings.outExpo }}
    >
      <div className="sw-detail-bar">
        <button type="button" className="sw-back-btn" onClick={onBack}>
          <Icon name="back" size={15} />
          <span>{uiText("Back")}</span>
        </button>

        <div className="sw-mode-seg" role="group" aria-label={uiText("Skill view mode")}>
          <button type="button" aria-pressed={mode === 'overview'} onClick={() => setMode('overview')}>
            {getLanguage().t.overview}
          </button>
          <button type="button" aria-pressed={mode === 'files'} onClick={() => setMode('files')}>
            <span>{getLanguage().t.files}</span>
            <em>{fileCountBadge}</em>
          </button>
        </div>

        <div className="sw-detail-actions">
          <button
            ref={moreRef}
            type="button"
            className="icon-button"
            aria-label={uiText("More skill actions")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(v => !v)}
          >
            <Icon name="more-horizontal" size={15} />
          </button>
          <AnchoredPopover
            open={menuOpen}
            anchor={moreRef.current}
            placement="bottom-end"
            sideOffset={6}
            onClose={() => setMenuOpen(false)}
            className="sw-filter-pop"
            role="menu"
            label={uiText("Skill actions")}
          >
            <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); copyText(`$${item.name}`); }}>
              <span><Icon name="copy" size={13} />{uiText("Copy")} <code>${item.name}</code></span>
            </button>
            <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); copyText(`/${item.name}`); }}>
              <span><Icon name="copy" size={13} />{uiText("Copy")} <code>/{item.name}</code></span>
            </button>
            {(skillMdBody || read?.content) && (
              <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); downloadSkillMarkdown(item.name, skillMdBody || read!.content); }}>
                <span><Icon name="download" size={13} />{uiText("Download SKILL.md")}</span>
              </button>
            )}
            {projectMatch && onPath && (
              <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); onPath(skillPath(projectMatch.name)); }}>
                <span><Icon name="pencil" size={13} />{uiText("Open in Studio editor")}</span>
              </button>
            )}
          </AnchoredPopover>
          {onUseSkill && (
            <button type="button" className="primary sw-cta-pill" title={uiText("Insert into Agent composer without sending")} onClick={() => onUseSkill(item.name)}>
              <Icon name="chat" size={14} />
              <span>{uiText("Use in chat")}</span>
            </button>
          )}
        </div>
      </div>

      {problem && (
        <div className="inline-error" role="alert">
          <p>{problem}</p>
          <button onClick={() => loadFile(activeFile)}>{getLanguage().t.tryAgain}</button>
        </div>
      )}

      {mode === 'overview' ? (
        <div className="sw-overview">
          <header className="sw-hero">
            <div className="sw-hero-id">
              <SkillIconBadge
                name={item.name}
                description={item.description}
                layer={item.scope === 'project' ? 'project' : 'installed'}
                iconDataUrl={item.iconDataUrl}
                brandColor={item.brandColor}
                size="lg"
              />
              <div className="sw-hero-copy">
                <h2 id="skill-title">{item.name}</h2>
                <p className="sw-hero-sub">
                  {item.scope === 'project' ? uiText("Project skill") : item.system ? uiText("Agent system skill") : uiText("Installed locally")} · {agentLabels}
                </p>
              </div>
            </div>
          </header>

          {projectStatus?.tone === 'outside' && projectMatch && (
            <div className="skills-banner tone-outside" role="status">
              <Icon name="info" size={14} />
              <span>{uiText("This project skill was written outside Rho and has no recorded review.")}</span>
              {onOpenProjectSkill && (
                <button type="button" className="small-button skills-review-btn" onClick={() => onOpenProjectSkill(projectMatch.name)}>
                  {uiText("Review in Project")}
                </button>
              )}
            </div>
          )}

          {onUseSkill && (
            <div className="sw-showcase" aria-label={uiText("Try this skill")}>
              {prompts.map(prompt => (
                <button key={prompt} type="button" className="sw-prompt-pill" onClick={() => onUseSkill(item.name)}>
                  <SkillIconBadge
                    name={item.name}
                    description={item.description}
                    layer={item.scope === 'project' ? 'project' : 'installed'}
                    iconDataUrl={item.iconDataUrl}
                    brandColor={item.brandColor}
                    size="xs"
                  />
                  <span className="sw-prompt-skill">{item.name}</span>
                  <span className="sw-prompt-text">{prompt}</span>
                  <span className="sw-prompt-go" aria-hidden="true"><Icon name="chevron" size={12} /></span>
                </button>
              ))}
            </div>
          )}

          {item.description && <p className="sw-lead-desc">{item.description}</p>}

          {siblingFiles.length > 0 && (
            <section className="sw-block" aria-label={uiText("Bundled files")}>
              <div className="sw-block-head">
                <h3>{getLanguage().t.files} <em>{fileCountBadge}</em></h3>
                <button type="button" className="text-button" onClick={() => setMode('files')}>
                  {uiText("Open package browser")}
                </button>
              </div>
              <ul className="sw-bundled-list">
                {siblingFiles.slice(0, 8).map(file => (
                  <li key={file.path}>
                    <button
                      type="button"
                      className="sw-bundled-row"
                      onClick={() => { setActiveFile(file.path); setMode('files'); }}
                    >
                      <Icon name={skillFileIcon(file.kind, file.path)} size={15} />
                      <span className="sw-bundled-path">{file.path}</span>
                      <span className="sw-bundled-size">{size(file.bytes)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {siblingFiles.length > 8 && (
                <button type="button" className="text-button sw-section-more" onClick={() => setMode('files')}>
                  {uiText("View all")} {fileCountBadge} {uiText("files")}
                </button>
              )}
            </section>
          )}

          <section className="sw-block" aria-labelledby="skills-text-title">
            <div className="sw-block-head">
              <h3 id="skills-text-title">{uiText("Instructions")}</h3>
              <button type="button" className="text-button" onClick={() => { setActiveFile('SKILL.md'); setMode('files'); }}>
                {uiText("Inspect SKILL.md")}
              </button>
            </div>
            {loading && !skillMdBody ? (
              <p className="quiet-empty" role="status">{uiText("Reading")} {item.name}…</p>
            ) : (
              <div className="skills-md">
                <AgentMarkdown text={withoutFrontmatter(skillMdBody || read?.content || '', item.name)} streaming={false} />
              </div>
            )}
            {read?.truncated && activeFile === 'SKILL.md' && (
              <p className="skills-note">{uiText("Preview truncated to the first 64 KiB of SKILL.md.")}</p>
            )}
          </section>

          <section className="sw-block" aria-label={uiText("Skill information")}>
            <div className="sw-block-head"><h3>{uiText("Information")}</h3></div>
            <dl className="sw-info-table">
              <dt>{uiText("Invoke")}</dt>
              <dd className="sw-info-code-list"><code>${item.name}</code><code>/{item.name}</code></dd>
              <dt>{uiText("Scope")}</dt>
              <dd>{item.scope === 'project' ? getLanguage().t.projectFolder : item.system ? uiText("User (Agent system)") : uiText("User (local machine)")}</dd>
              <dt>{getLanguage().t.agents}</dt>
              <dd>{agentLabels}</dd>
              <dt>{uiText("Source")}</dt>
              <dd><code>{item.displayPath}</code></dd>
              {item.sources.length > 1 && (
                <>
                  <dt>{uiText("Also in")}</dt>
                  <dd className="sw-info-code-list">
                    {item.sources.slice(1).map(s => <code key={s.displayPath}>{s.displayPath}</code>)}
                  </dd>
                </>
              )}
              <dt>{uiText("Package")}</dt>
              <dd>{files.length} {files.length === 1 ? 'file' : 'files'} · {size(item.bytes)}{read?.omittedFiles ? ` (+${read.omittedFiles} more)` : ''}</dd>
              <dt>{uiText("Updated")}</dt>
              <dd>{when(item.modifiedAt).text}</dd>
            </dl>
          </section>
        </div>
      ) : (
        <div className="sw-studio">
          <aside className="sw-tree-pane" aria-label={uiText("Skill package files")}>
            <div className="sw-tree-head">
              <strong>{getLanguage().t.files}</strong>
              <span>{fileCountBadge}</span>
            </div>
            <div className="sw-tree-scroll">
              <SkillFileTree
                key={item.id}
                nodes={treeNodes}
                activePath={activeFile}
                compactDefault={files.length > 24}
                onSelect={path => { setActiveFile(path); setRawView(false); }}
              />
            </div>
          </aside>

          <div className="sw-editor-pane">
            <div className="sw-editor-toolbar">
              <span className="sw-editor-filepath">
                <Icon name={skillFileIcon(files.find(f => f.path === activeFile)?.kind ?? 'text', activeFile)} size={14} />
                <span>{activeFile}</span>
                {read && <small>{size(read.bytes)}{read.truncated ? ' · truncated' : ''}</small>}
              </span>
              <div className="sw-editor-tools">
                {activeFile.endsWith('.md') && !read?.binary && (
                  <div className="sw-mode-seg" role="group" aria-label={uiText("Markdown view")}>
                    <button type="button" aria-pressed={!rawView} onClick={() => setRawView(false)}>{uiText("Preview")}</button>
                    <button type="button" aria-pressed={rawView} onClick={() => setRawView(true)}>{uiText("Source")}</button>
                  </div>
                )}
                {read && !read.binary && read.content && (
                  <button type="button" className="small-button" onClick={() => copyText(read.content)}>
                    <Icon name={copied ? 'check' : 'copy'} size={13} />
                    <span>{copied ? uiText("Copied") : uiText("Copy")}</span>
                  </button>
                )}
              </div>
            </div>

            {activeFile === 'SKILL.md' && (
              <div className="sw-form-fields">
                <div className="sw-field-row">
                  <span className="sw-field-label">{uiText("Name")}</span>
                  <div className="sw-field-control">
                    <div className="sw-ro-field">{item.name}</div>
                  </div>
                </div>
                <div className="sw-field-row">
                  <span className="sw-field-label">{uiText("Description")}</span>
                  <div className="sw-field-control">
                    <div className="sw-ro-field multiline">{item.description || uiText("No description in SKILL.md frontmatter.")}</div>
                    <div className="sw-field-hint">
                      <span>{uiText("Read-only local installation (")}{item.displayPath})</span>
                      <span>{item.description.length} {uiText("chars")}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="sw-editor-content">
              {loading ? (
                <p className="quiet-empty" role="status">{uiText("Reading")} {activeFile}…</p>
              ) : !read ? null : read.dataUrl ? (
                <div className="sw-asset-preview">
                  <img src={read.dataUrl} alt={activeFile} />
                  <small>{activeFile} · {size(read.bytes)}</small>
                  {read.content && <pre className="sw-code-view" style={{ width: '100%' }}>{read.content}</pre>}
                </div>
              ) : read.binary ? (
                <p className="quiet-empty">{uiText("Binary file (")}{size(read.bytes)}{uiText("). Preview unavailable in text view.")}</p>
              ) : activeFile.endsWith('.md') && !rawView ? (
                <div className="skills-md">
                  <AgentMarkdown
                    text={activeFile === 'SKILL.md' ? withoutFrontmatter(read.content, item.name) : read.content}
                    streaming={false}
                  />
                </div>
              ) : (
                <pre className="sw-code-view">{activeFile === 'SKILL.md' && !rawView ? readSkillMetadata(read.content).body : read.content}</pre>
              )}
            </div>
          </div>
        </div>
      )}
    </motion.article>
  );
}
