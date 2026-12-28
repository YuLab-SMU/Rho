import { getLanguage } from '../i18n/index.js';
import { uiText } from '../i18n/messages.js';
import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import type { BrowserClient } from '../../src/browser.js';
import { Icon } from '../icons.js';
import { AgentMarkdown } from '../markdown.js';
import { failure } from '../skills-work.js';
import { easings } from '../ui/index.js';
import { buildSkillTree, downloadSkillMarkdown, SkillIconBadge, type SkillFileEntry } from '../skill-visuals.js';
import { type OperationSummary, SkillFileTree, withoutFrontmatter } from './shared.js';

export function BuiltinSkillWorkbench({
  client,
  projectId,
  skill,
  initialMode,
  onBack,
  onUseSkill,
}: {
  client: BrowserClient;
  projectId: string;
  skill: OperationSummary;
  initialMode: 'overview' | 'files';
  onBack: () => void;
  onUseSkill?: (name: string) => void;
}) {
  const [mode, setMode] = useState<'overview' | 'files'>(initialMode);
  const [content, setContent] = useState<string>(skill.content ?? '');
  const [loading, setLoading] = useState(!skill.content);
  const [problem, setProblem] = useState('');
  const [rawView, setRawView] = useState(false);

  useEffect(() => {
    if (skill.content) { setContent(skill.content); setLoading(false); return; }
    let live = true;
    setLoading(true);
    void client.call('skill.read', { projectId, skillId: skill.id, expectedDigest: skill.digest }).then(
      res => { if (live) { setContent(res.content); setLoading(false); } },
      err => { if (live) { setProblem(failure(err)); setLoading(false); } },
    );
    return () => { live = false; };
  }, [client, projectId, skill.id, skill.digest]);

  const displayName = skill.presentation?.displayName || skill.id;
  const desc = skill.presentation?.description || skill.intent || '';
  const files: SkillFileEntry[] = [{ path: 'SKILL.md', bytes: new TextEncoder().encode(content).length, kind: 'markdown' }];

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
          <button type="button" aria-pressed={mode === 'overview'} onClick={() => setMode('overview')}>{getLanguage().t.overview}</button>
          <button type="button" aria-pressed={mode === 'files'} onClick={() => setMode('files')}>{uiText("Source")}</button>
        </div>

        <div className="sw-detail-actions">
          {content && (
            <button type="button" className="small-button" onClick={() => downloadSkillMarkdown(skill.id, content)}>
              <Icon name="download" size={13} />
              <span>{uiText("Download")}</span>
            </button>
          )}
          {onUseSkill && (
            <button type="button" className="primary sw-cta-pill" onClick={() => onUseSkill(skill.id)}>
              <Icon name="chat" size={14} />
              <span>{uiText("Use in chat")}</span>
            </button>
          )}
        </div>
      </div>

      {problem && <div className="inline-error" role="alert"><p>{problem}</p></div>}

      {mode === 'overview' ? (
        <div className="sw-overview">
          <header className="sw-hero">
            <div className="sw-hero-id">
              <SkillIconBadge name={skill.id} description={desc} layer="builtin" size="lg" />
              <div className="sw-hero-copy">
                <h2 id="skill-title">{displayName}</h2>
                <p className="sw-hero-sub">{uiText("Built-in Rho operation skill · v")}{skill.version} {uiText("· Versioned")}</p>
              </div>
            </div>
          </header>

          {desc && <p className="sw-lead-desc">{desc}</p>}

          <section className="sw-block" aria-labelledby="skills-text-title">
            <div className="sw-block-head"><h3 id="skills-text-title">{uiText("Instructions")}</h3></div>
            {loading ? (
              <p className="quiet-empty" role="status">{uiText("Reading")} {displayName}…</p>
            ) : (
              <div className="skills-md"><AgentMarkdown text={withoutFrontmatter(content, displayName)} streaming={false} /></div>
            )}
          </section>

          <section className="sw-block" aria-label={uiText("Skill information")}>
            <div className="sw-block-head"><h3>{uiText("Information")}</h3></div>
            <dl className="sw-info-table">
              <dt>{uiText("Skill ID")}</dt>
              <dd><code>{skill.id}</code></dd>
              <dt>{uiText("Source")}</dt>
              <dd><code>{skill.source || skill.id}</code></dd>
              <dt>{uiText("Version")}</dt>
              <dd>v{skill.version}</dd>
              {skill.requires && skill.requires.length > 0 && (
                <>
                  <dt>{uiText("Operations")}</dt>
                  <dd className="sw-info-code-list">{skill.requires.map(m => <code key={m}>{m}</code>)}</dd>
                </>
              )}
              {skill.verify && (
                <>
                  <dt>{uiText("Verify")}</dt>
                  <dd><code>{skill.verify.command}</code></dd>
                </>
              )}
              <dt>{uiText("Digest")}</dt>
              <dd><code>{skill.digest.slice(0, 16)}</code></dd>
            </dl>
          </section>
        </div>
      ) : (
        <div className="sw-studio">
          <aside className="sw-tree-pane" aria-label={uiText("Skill package files")}>
            <div className="sw-tree-head"><strong>{getLanguage().t.files}</strong><span>1</span></div>
            <div className="sw-tree-scroll">
              <SkillFileTree nodes={buildSkillTree(files)} activePath="SKILL.md" onSelect={() => {}} />
            </div>
          </aside>
          <div className="sw-editor-pane">
            <div className="sw-editor-toolbar">
              <span className="sw-editor-filepath"><Icon name="document" size={14} /><span>{skill.source || 'SKILL.md'}</span></span>
              <div className="sw-editor-tools">
                <div className="sw-mode-seg" role="group" aria-label={uiText("Markdown view")}>
                  <button type="button" aria-pressed={!rawView} onClick={() => setRawView(false)}>{uiText("Preview")}</button>
                  <button type="button" aria-pressed={rawView} onClick={() => setRawView(true)}>{uiText("Source")}</button>
                </div>
              </div>
            </div>
            <div className="sw-editor-content">
              {rawView ? <pre className="sw-code-view">{content}</pre> : <div className="skills-md"><AgentMarkdown text={withoutFrontmatter(content, displayName)} streaming={false} /></div>}
            </div>
          </div>
        </div>
      )}
    </motion.article>
  );
}
