import { setLanguage, useLanguage } from './index.js';

export function LanguageSwitcher() {
  const { mode, t } = useLanguage();
  return <>
    <div className="nav-tools-label">{t.language}</div>
    <div className="theme-panel">
      <div className="theme-mode-seg" role="group" aria-label={t.language}>
        {(['system', 'en', 'zh-CN'] as const).map(id => {
          const selected = mode === id;
          return <button key={id} type="button" className={'theme-mode-btn' + (selected ? ' active' : '')}
            lang={id === 'system' ? undefined : id} aria-pressed={selected}
            title={id === 'system' ? t.followSystem : undefined}
            aria-label={id === 'system' ? t.followSystem : undefined} onClick={() => setLanguage(id)}>
            {selected && <span className="theme-mode-pill" aria-hidden="true" />}
            <span className="theme-mode-label">{id === 'system' ? t.systemLanguage : id === 'en' ? 'English' : '简体中文'}</span>
          </button>;
        })}
      </div>
    </div>
  </>;
}
