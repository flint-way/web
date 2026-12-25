import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { readStoredJSON } from './helpers';
import type {
  ActiveView,
  LeftView,
  SessionItem,
  TaskHistoryItem,
  ThemeMode,
  ThemePreference,
  UserSettings,
  WorkbenchTab,
} from '@/lib/types';

export interface UIContextValue {
  theme: ThemeMode;
  themePreference: ThemePreference;
  setThemePreference: (p: ThemePreference) => void;
  setTheme: (t: ThemeMode) => void;
  toggleTheme: () => void;
  leftCollapsed: boolean;
  setLeftCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  leftView: LeftView;
  setLeftView: (v: LeftView) => void;
  rightOpen: boolean;
  setRightOpen: React.Dispatch<React.SetStateAction<boolean>>;
  activeView: ActiveView;
  setActiveView: (v: ActiveView) => void;
  workbenchTab: WorkbenchTab;
  setWorkbenchTab: React.Dispatch<React.SetStateAction<WorkbenchTab>>;
  openWorkbenchTab: (tab: WorkbenchTab) => void;

  settings: UserSettings;
  updateSettings: (patch: Partial<UserSettings>) => void;
  hiddenExtensions: string[];
  toggleExtensionHidden: (name: string) => void;
  taskHistory: TaskHistoryItem[];
  recordTaskHistory: (name: string) => void;

  cmdPaletteOpen: boolean;
  setCmdPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  workspaceModalOpen: boolean;
  setWorkspaceModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  newSessionModalOpen: boolean;
  setNewSessionModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  deleteSessionTarget: SessionItem | null;
  setDeleteSessionTarget: React.Dispatch<React.SetStateAction<SessionItem | null>>;
  composerDraftInsert: { text: string; seq: number } | null;
  insertIntoComposer: (text: string) => void;
  composerRestore: { text: string; seq: number } | null;
  restoreToComposer: (text: string) => void;
  requestedArtifactMatch: { content: string; seq: number } | null;
  previewArtifactCode: (code: string) => void;
}

const UIContext = createContext<UIContextValue | null>(null);

export function UIProvider({ children }: { children: React.ReactNode }) {
  const [themePreference, setThemePreferenceState] = useState<ThemePreference>(() => {
    const saved = localStorage.getItem('flintway_theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    return 'system';
  });
  const [systemTheme, setSystemTheme] = useState<ThemeMode>(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches
      ? 'light'
      : 'dark'
  );
  const theme: ThemeMode = themePreference === 'system' ? systemTheme : themePreference;

  const [leftCollapsed, setLeftCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [leftView, setLeftView] = useState<LeftView>('sessions');
  const [rightOpen, setRightOpen] = useState(false);
  const [activeView, setActiveView] = useState<ActiveView>('chat');
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab>('artifact');

  const [settings, setSettings] = useState<UserSettings>(() => readStoredJSON('flintway_settings', {}));
  const [hiddenExtensions, setHiddenExtensions] = useState<string[]>(() =>
    readStoredJSON('flintway_ext_hidden', [])
  );
  const [taskHistory, setTaskHistory] = useState<TaskHistoryItem[]>(() =>
    readStoredJSON('flintway_task_history', [])
  );

  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [newSessionModalOpen, setNewSessionModalOpen] = useState(false);
  const [deleteSessionTarget, setDeleteSessionTarget] = useState<SessionItem | null>(null);
  const [composerDraftInsert, setComposerDraftInsert] = useState<{ text: string; seq: number } | null>(null);
  const [composerRestore, setComposerRestore] = useState<{ text: string; seq: number } | null>(null);
  const [requestedArtifactMatch, setRequestedArtifactMatch] = useState<{ content: string; seq: number } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (ev: MediaQueryListEvent) => setSystemTheme(ev.matches ? 'light' : 'dark');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const setThemePreference = useCallback((p: ThemePreference) => {
    setThemePreferenceState(p);
    localStorage.setItem('flintway_theme', p);
  }, []);

  const setTheme = useCallback(
    (t: ThemeMode) => {
      setThemePreference(t);
    },
    [setThemePreference]
  );

  const toggleTheme = useCallback(() => {
    setThemePreference(theme === 'dark' ? 'light' : 'dark');
  }, [theme, setThemePreference]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    document.documentElement.style.setProperty('--ui-scale', String(settings.scale || 1));
    document.documentElement.dataset.reduceMotion = settings.reduceMotion ? '1' : '0';
  }, [settings]);

  const updateSettings = useCallback((patch: Partial<UserSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      localStorage.setItem('flintway_settings', JSON.stringify(next));
      return next;
    });
  }, []);

  const openWorkbenchTab = useCallback((tab: WorkbenchTab) => {
    const viewMap: Partial<Record<WorkbenchTab, ActiveView>> = {
      tasks: 'tasks',
      config: 'knowledge',
      tools: 'extensions',
      extensions: 'extensions',
      models: 'models',
      permissions: 'security',
      metrics: 'metrics',
      settings: 'settings',
    };
    const targetView = viewMap[tab];
    if (targetView) {
      setActiveView(targetView);
      return;
    }
    setActiveView('chat');
    setWorkbenchTab(tab);
    setRightOpen(true);
  }, []);

  const toggleExtensionHidden = useCallback((name: string) => {
    setHiddenExtensions((prev) => {
      const next = prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name];
      localStorage.setItem('flintway_ext_hidden', JSON.stringify(next));
      return next;
    });
  }, []);

  const recordTaskHistory = useCallback((name: string) => {
    setTaskHistory((prev) => {
      const next = [
        { name, at: new Date().toLocaleTimeString('zh-CN', { hour12: false }) },
        ...prev,
      ].slice(0, 12);
      localStorage.setItem('flintway_task_history', JSON.stringify(next));
      return next;
    });
  }, []);

  const insertIntoComposer = useCallback((text: string) => {
    setComposerDraftInsert((prev) => ({ text, seq: (prev?.seq || 0) + 1 }));
  }, []);

  const restoreToComposer = useCallback((text: string) => {
    setComposerRestore((prev) => ({ text, seq: (prev?.seq || 0) + 1 }));
  }, []);

  const previewArtifactCode = useCallback((code: string) => {
    setRequestedArtifactMatch((prev) => ({ content: code, seq: (prev?.seq || 0) + 1 }));
    setActiveView('chat');
    setWorkbenchTab('artifact');
    setRightOpen(true);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setCmdPaletteOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdPaletteOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setLeftCollapsed((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        openWorkbenchTab('settings');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openWorkbenchTab]);

  const value = useMemo<UIContextValue>(
    () => ({
      theme,
      themePreference,
      setThemePreference,
      setTheme,
      toggleTheme,
      leftCollapsed,
      setLeftCollapsed,
      leftView,
      setLeftView,
      rightOpen,
      setRightOpen,
      activeView,
      setActiveView,
      workbenchTab,
      setWorkbenchTab,
      openWorkbenchTab,
      settings,
      updateSettings,
      hiddenExtensions,
      toggleExtensionHidden,
      taskHistory,
      recordTaskHistory,
      cmdPaletteOpen,
      setCmdPaletteOpen,
      workspaceModalOpen,
      setWorkspaceModalOpen,
      newSessionModalOpen,
      setNewSessionModalOpen,
      deleteSessionTarget,
      setDeleteSessionTarget,
      composerDraftInsert,
      insertIntoComposer,
      composerRestore,
      restoreToComposer,
      requestedArtifactMatch,
      previewArtifactCode,
    }),
    [
      theme,
      themePreference,
      setThemePreference,
      setTheme,
      toggleTheme,
      leftCollapsed,
      leftView,
      rightOpen,
      activeView,
      workbenchTab,
      openWorkbenchTab,
      settings,
      updateSettings,
      hiddenExtensions,
      toggleExtensionHidden,
      taskHistory,
      recordTaskHistory,
      cmdPaletteOpen,
      workspaceModalOpen,
      newSessionModalOpen,
      deleteSessionTarget,
      composerDraftInsert,
      insertIntoComposer,
      composerRestore,
      restoreToComposer,
      requestedArtifactMatch,
      previewArtifactCode,
    ]
  );

  return <UIContext.Provider value={value}>{children}</UIContext.Provider>;
}

export function useUIStore(): UIContextValue {
  const ctx = useContext(UIContext);
  if (!ctx) throw new Error('useUIStore must be used within UIProvider');
  return ctx;
}
