import { useEffect, useRef, useState } from 'react';
import type { BrowserClient, LocalAppSummary, SaveLocalAppInput } from '../src/browser.js';
import { uiText } from './i18n/messages.js';

interface Options {
  client: BrowserClient;
  projectId?: string;
  enabled: boolean;
  inApp: boolean;
  showApp: () => void;
  showOverview: () => void;
  refreshHosts: () => void;
  setNotice: (message: string, scope: 'global') => void;
}

export function useLocalApps({ client, projectId, enabled, inApp, showApp, showOverview, refreshHosts, setNotice }: Options) {
  const [localApps, setLocalApps] = useState<LocalAppSummary[]>([]);
  const [activeAppId, setActiveAppId] = useState<string | null>(null);
  const [openingAppId, setOpeningAppId] = useState<string | null>(null);
  const [stoppingAppId, setStoppingAppId] = useState<string | null>(null);
  const [appDialog, setAppDialog] = useState<{ open: boolean; editing: LocalAppSummary | null; saving: boolean; error: string }>({ open: false, editing: null, saving: false, error: '' });
  const prevAppRef = useRef<{ inApp: boolean; appId: string | null }>({ inApp: false, appId: null });
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void client.localAppsList().then(r => { if (!cancelled) setLocalApps(r.apps); }, () => {});
    return () => { cancelled = true; };
  }, [client, enabled]);

  // When leaving the embedded Hoploom app back to Rho views, refresh Hoploom hosts silently
  // so any newly added/edited server shows up right away in Servers & Agent environment picker.
  useEffect(() => {
    const prev = prevAppRef.current;
    if (prev.inApp && prev.appId === 'hoploom' && (!inApp || activeAppId !== 'hoploom')) {
      refreshHosts();
    }
    prevAppRef.current = { inApp, appId: activeAppId };
  }, [inApp, activeAppId, refreshHosts]);

  async function openLocalApp(id: string, restart = false) {
    setActiveAppId(id);
    showApp();
    setOpeningAppId(id);
    try {
      const result = await client.localAppOpen({ id, projectId, restart });
      setLocalApps(prev => {
        const exists = prev.some(a => a.id === result.app.id);
        return exists ? prev.map(a => (a.id === result.app.id ? result.app : a)) : [...prev, result.app];
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : uiText("The local app did not respond.");
      setLocalApps(prev => prev.map(a => (a.id === id ? { ...a, status: 'error', lastError: message } : a)));
    } finally {
      setOpeningAppId(curr => (curr === id ? null : curr));
    }
  }

  async function stopLocalApp(id: string) {
    setStoppingAppId(id);
    try {
      const result = await client.localAppStop({ id });
      setLocalApps(result.apps);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : uiText("Could not stop the local app."), 'global');
    } finally {
      setStoppingAppId(curr => (curr === id ? null : curr));
    }
  }

  async function saveLocalApp(input: SaveLocalAppInput, openAfter: boolean) {
    setAppDialog(d => ({ ...d, saving: true, error: '' }));
    try {
      const result = await client.localAppSave(input);
      setLocalApps(result.apps);
      closeDialog();
      if (openAfter) void openLocalApp(result.app.id, false);
    } catch (e) {
      setAppDialog(d => ({ ...d, saving: false, error: e instanceof Error ? e.message : String(e) }));
    }
  }

  async function removeLocalApp(id: string) {
    try {
      const result = await client.localAppRemove({ id });
      setLocalApps(result.apps);
      if (activeAppId === id) {
        setActiveAppId(null);
        if (inApp) showOverview();
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e), 'global');
    }
  }

  const editApp = (editing: LocalAppSummary | null) => setAppDialog({ open: true, editing, saving: false, error: '' });
  const closeDialog = () => setAppDialog({ open: false, editing: null, saving: false, error: '' });
  const activeApp = activeAppId ? localApps.find(a => a.id === activeAppId) ?? null : null;
  return { localApps, activeAppId, activeApp, openingAppId, stoppingAppId, appDialog,
    openLocalApp, stopLocalApp, saveLocalApp, removeLocalApp, editApp, closeDialog };
}
