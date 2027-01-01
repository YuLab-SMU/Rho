import { uiText } from './i18n/messages.js';
import { useState } from 'react';
import { FloatingMenu, under } from './shell/menu.js';
import { languageNames, type Language } from './explore.js';
import { Icon } from './icons.js';

// Where a result or a script offers its exploration in the Notebook. A script is staged for review. Choosing a language
// for a table runs its load and preview cell immediately.
export function ExploreIn({ languages, busy, title, onExplore }: { languages: Language[]; busy?: boolean; title: (language: Language) => string; onExplore: (language: Language) => void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  if (languages.length === 1) {
    const [language] = languages;
    return <button type="button" className="explore-in explore-in-one" disabled={busy} title={title(language)} onClick={() => onExplore(language)}>
      <Icon name="code" size={13} stroke={2} />{uiText("Prepare")} {languageNames[language]} {uiText("cell")}</button>;
  }
  return <>
    <button type="button" className="explore-in" aria-haspopup="menu" aria-expanded={!!anchor}
      aria-label={busy ? uiText("Loading…") : uiText("Load in")}
      title={uiText("Load and preview in the Notebook")} disabled={busy}
      onClick={e => setAnchor(anchor ? null : e.currentTarget)}>
      <Icon name="code" size={14} /><span>{busy ? uiText("Loading…") : uiText("Load in")}</span><Icon name="chevron" size={11} />
    </button>
    {anchor && <FloatingMenu at={under(anchor)} anchor={anchor} label={uiText("Load and preview in the Notebook")}
      onClose={focus => { setAnchor(null); if (focus) anchor.focus(); }}>
      {languages.map(language => <button key={language} type="button" role="menuitem" disabled={busy}
        title={title(language)} onClick={() => onExplore(language)}>
        <Icon name="code" size={15} />{uiText("Load and preview in")} {languageNames[language]}
      </button>)}
    </FloatingMenu>}
  </>;
}
