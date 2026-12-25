import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CloudDownload,
  Eye,
  EyeOff,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useWorkbenchStore } from '@/store/useFlintwayStore';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { ModelGroup } from '@/lib/types';

interface ProviderPreset {
  name: string;
  short: string;
  badgeClass: string;
  base_url: string;
  models: string;
  desc: string;
}

const PRESETS: ProviderPreset[] = [
  {
    name: 'DeepSeek',
    short: 'DS',
    badgeClass: 'bg-indigo-500/15 text-indigo-500 dark:text-indigo-400',
    base_url: 'https://api.deepseek.com/v1',
    models: 'deepseek-chat, deepseek-reasoner',
    desc: '高性价比中文推理与代码模型',
  },
  {
    name: 'OpenAI',
    short: 'OA',
    badgeClass: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
    base_url: 'https://api.openai.com/v1',
    models: 'gpt-4o, gpt-4o-mini',
    desc: 'GPT-4o / o3 系列官方接口',
  },
  {
    name: 'Google Gemini',
    short: 'GM',
    badgeClass: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
    base_url: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    models: 'gemini-2.5-pro, gemini-2.5-flash',
    desc: 'OpenAI 兼容端点，长上下文多模态',
  },
  {
    name: 'OpenRouter',
    short: 'OR',
    badgeClass: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
    base_url: 'https://openrouter.ai/api/v1',
    models: 'anthropic/claude-3.7-sonnet, openai/gpt-4o',
    desc: '一站聚合 Claude、GPT、Gemini 等主流模型',
  },
  {
    name: 'Ollama (本地)',
    short: 'OL',
    badgeClass: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    base_url: 'http://127.0.0.1:11434/v1',
    models: 'qwen2.5:14b, llama3.2',
    desc: '本机离线运行，无需 API Key',
  },
  {
    name: '自定义服务商',
    short: 'AI',
    badgeClass: 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]',
    base_url: '',
    models: '',
    desc: '任意兼容 OpenAI 协议的中转或私有端点',
  },
];

function getProviderBadge(name: string): { short: string; badgeClass: string } {
  const lower = name.toLowerCase();
  if (lower.includes('deepseek')) return PRESETS[0];
  if (lower.includes('openai') || lower.includes('gpt')) return PRESETS[1];
  if (lower.includes('gemini') || lower.includes('google')) return PRESETS[2];
  if (lower.includes('openrouter') || lower.includes('claude')) return PRESETS[3];
  if (lower.includes('ollama') || lower.includes('local') || lower.includes('本地')) return PRESETS[4];
  const letters = name.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '').slice(0, 2).toUpperCase() || 'AI';
  return { short: letters, badgeClass: 'bg-[var(--accent-soft)] text-[var(--accent-hover)]' };
}

export function ModelsPane() {
  const { modelsData, loadModels, switchModel } = useWorkbenchStore();

  const groups = modelsData.groups || [];
  const groupedModelSet = useMemo(
    () => new Set(groups.flatMap((g) => g.models || [])),
    [groups]
  );
  const ungroupedModels = useMemo(
    () => (modelsData.models || []).filter((m) => !groupedModelSet.has(m)),
    [modelsData.models, groupedModelSet]
  );

  const [selectedId, setSelectedId] = useState<string>('');
  const [creating, setCreating] = useState(false);

  // Create form state
  const [selectedPreset, setSelectedPreset] = useState<string>('');
  const [newName, setNewName] = useState('');
  const [newBaseUrl, setNewBaseUrl] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [showNewKey, setShowNewKey] = useState(false);
  const [newModelsText, setNewModelsText] = useState('');
  const [savingNew, setSavingNew] = useState(false);

  // Selected provider edit state
  const [editName, setEditName] = useState('');
  const [editBaseUrl, setEditBaseUrl] = useState('');
  const [editApiKey, setEditApiKey] = useState('');
  const [showEditKey, setShowEditKey] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Per-group remote fetch & inline model add
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [fetchedModels, setFetchedModels] = useState<Record<string, string[]>>({});
  const [remoteFilter, setRemoteFilter] = useState('');
  const [inlineModelInput, setInlineModelInput] = useState('');

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  // Auto-select first provider (or active provider) when groups load
  useEffect(() => {
    if (creating) return;
    if (groups.length === 0) {
      setSelectedId('');
      return;
    }
    if (!selectedId || !groups.some((g) => g.id === selectedId)) {
      const activeGroup = groups.find((g) => (g.models || []).includes(modelsData.current || ''));
      setSelectedId((activeGroup || groups[0]).id);
    }
  }, [groups, selectedId, creating, modelsData.current]);

  const activeGroup: ModelGroup | undefined = useMemo(
    () => groups.find((g) => g.id === selectedId),
    [groups, selectedId]
  );

  // Sync edit fields when switching selected provider
  useEffect(() => {
    if (!activeGroup) return;
    setEditName(activeGroup.name || '');
    setEditBaseUrl(activeGroup.base_url || '');
    setEditApiKey('');
    setShowEditKey(false);
    setConfirmDeleteId(null);
    setRemoteFilter('');
    setInlineModelInput('');
  }, [activeGroup?.id, activeGroup?.name, activeGroup?.base_url]);

  const startCreate = (preset?: ProviderPreset) => {
    setCreating(true);
    setSelectedPreset(preset?.name || '');
    setNewName(preset && preset.name !== '自定义服务商' ? preset.name : '');
    setNewBaseUrl(preset?.base_url || '');
    setNewApiKey('');
    setShowNewKey(false);
    setNewModelsText(preset?.models || '');
  };

  const handleCreateProvider = async () => {
    if (!newName.trim()) {
      toast.info('请输入服务商名称');
      return;
    }
    const parsedModels = newModelsText
      .split(/[\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    setSavingNew(true);
    try {
      const hadActiveModel = Boolean(modelsData.current);
      await api.upsertModelGroup({
        name: newName.trim(),
        base_url: newBaseUrl.trim(),
        api_key: newApiKey.trim() || undefined,
        models: parsedModels,
      });
      await loadModels();
      setCreating(false);
      // 首次配置时自动选中该服务商的第一个模型，免去二次手动切换
      if (!hadActiveModel && parsedModels.length > 0) {
        await switchModel(parsedModels[0]);
      }
      toast.success(`已添加服务商「${newName.trim()}」`);
    } catch (e) {
      toast.error('添加失败: ' + (e as Error).message);
    } finally {
      setSavingNew(false);
    }
  };

  const isEditDirty =
    Boolean(activeGroup) &&
    (editName.trim() !== (activeGroup?.name || '') ||
      editBaseUrl.trim() !== (activeGroup?.base_url || '') ||
      Boolean(editApiKey.trim()));

  const handleSaveConnection = async () => {
    if (!activeGroup || !editName.trim() || !isEditDirty) return;
    setSavingEdit(true);
    try {
      await api.upsertModelGroup({
        id: activeGroup.id,
        name: editName.trim(),
        base_url: editBaseUrl.trim(),
        api_key: editApiKey.trim() || undefined,
        models: activeGroup.models || [],
      });
      setEditApiKey('');
      await loadModels();
      toast.success('连接配置已保存');
    } catch (e) {
      toast.error('保存失败: ' + (e as Error).message);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteGroup = async (g: ModelGroup) => {
    if (confirmDeleteId !== g.id) {
      setConfirmDeleteId(g.id);
      setTimeout(() => setConfirmDeleteId((cur) => (cur === g.id ? null : cur)), 3000);
      return;
    }
    setConfirmDeleteId(null);
    try {
      await api.deleteModelGroup(g.id);
      await loadModels();
      toast.success(`已移除「${g.name}」`);
    } catch (e) {
      toast.error('删除失败: ' + (e as Error).message);
    }
  };

  const toggleModelInGroup = async (g: ModelGroup, modelId: string, add: boolean) => {
    const nextModels = add
      ? Array.from(new Set([...(g.models || []), modelId]))
      : (g.models || []).filter((m) => m !== modelId);
    try {
      await api.upsertModelGroup({
        id: g.id,
        name: g.name,
        base_url: g.base_url,
        models: nextModels,
      });
      await loadModels();
    } catch (e) {
      toast.error('更新模型失败: ' + (e as Error).message);
    }
  };

  const handleAddInlineModel = async () => {
    if (!activeGroup) return;
    const val = inlineModelInput.trim();
    if (!val) return;
    await toggleModelInGroup(activeGroup, val, true);
    setInlineModelInput('');
    if (!modelsData.current) {
      await switchModel(val);
    }
    toast.success(`已添加 ${val}`);
  };

  const handleFetchRemote = async (g: ModelGroup) => {
    setFetchingId(g.id);
    try {
      const res = await api.fetchModelGroup(g.id);
      setFetchedModels((prev) => ({ ...prev, [g.id]: res.models || [] }));
      toast.success(`已获取 ${res.models?.length || 0} 个可用模型`);
    } catch (e) {
      toast.error('拉取模型失败: ' + (e as Error).message);
    } finally {
      setFetchingId(null);
    }
  };

  const showCreateCanvas = creating || groups.length === 0;
  const activeFetched = activeGroup ? fetchedModels[activeGroup.id] || [] : [];
  const filteredRemote = useMemo(() => {
    const q = remoteFilter.trim().toLowerCase();
    return activeFetched.filter((m) => !q || m.toLowerCase().includes(q)).slice(0, 40);
  }, [activeFetched, remoteFilter]);

  return (
    <div className="flex h-full min-h-[460px] flex-col gap-5 md:flex-row">
      {/* Left Provider Rail */}
      <div className="flex shrink-0 flex-col gap-2 md:w-52">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-semibold text-[var(--text-secondary)]">模型服务商</span>
          <button
            type="button"
            onClick={() => startCreate()}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--accent-hover)] transition-colors hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            添加
          </button>
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-1 md:flex-col md:overflow-visible md:pb-0">
          {groups.map((g) => {
            const badge = getProviderBadge(g.name);
            const isSelected = !showCreateCanvas && g.id === activeGroup?.id;
            const hasActiveModel = (g.models || []).includes(modelsData.current || '');
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => {
                  setCreating(false);
                  setSelectedId(g.id);
                }}
                className={cn(
                  'flex shrink-0 items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition-all cursor-pointer md:w-full',
                  isSelected
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                )}
              >
                <div
                  className={cn(
                    'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold tracking-tight',
                    badge.badgeClass
                  )}
                >
                  {badge.short}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium">{g.name}</span>
                    {hasActiveModel && (
                      <span
                        title="当前对话正在使用此服务商"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500"
                      />
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {(g.models || []).length} 个模型
                  </div>
                </div>
              </button>
            );
          })}

          {groups.length === 0 && (
            <div className="rounded-xl bg-[var(--bg-base)] px-3 py-4 text-xs text-[var(--text-muted)]">
              尚未添加服务商，请从右侧选择预设快速接入。
            </div>
          )}
        </div>

        {ungroupedModels.length > 0 && (
          <div className="mt-2 rounded-xl bg-[var(--bg-base)] p-2.5">
            <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">环境变量默认模型</div>
            <div className="flex flex-wrap gap-1.5">
              {ungroupedModels.map((m) => {
                const isCurrent = m === modelsData.current;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => void switchModel(m)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs transition-colors cursor-pointer',
                      isCurrent
                        ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-hover)]'
                        : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    {isCurrent && <Check className="h-3 w-3" />}
                    <span className="truncate max-w-[140px]">{m}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Right Detail Canvas */}
      <div className="min-w-0 flex-1 rounded-2xl bg-[var(--bg-base)] p-5">
        {showCreateCanvas ? (
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">接入模型服务商</h3>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  选择常用服务商预设或自定义 OpenAI 兼容端点，填入 API Key 即可开始对话
                </p>
              </div>
              {groups.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            {/* Preset Cards Grid */}
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {PRESETS.map((p) => {
                const active = selectedPreset === p.name;
                return (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => startCreate(p)}
                    className={cn(
                      'flex items-start gap-2.5 rounded-xl p-3 text-left transition-all cursor-pointer',
                      active
                        ? 'bg-[var(--bg-surface)] ring-2 ring-[var(--accent)] shadow-xs'
                        : 'bg-[var(--bg-surface)]/75 hover:bg-[var(--bg-surface)]'
                    )}
                  >
                    <div
                      className={cn(
                        'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold',
                        p.badgeClass
                      )}
                    >
                      {p.short}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-[var(--text-primary)]">{p.name}</div>
                      <div className="mt-0.5 line-clamp-1 text-[11px] text-[var(--text-muted)]">{p.desc}</div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Form Fields */}
            <div className="space-y-3.5 rounded-xl bg-[var(--bg-surface)] p-4">
              <div className="grid gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">服务商名称</label>
                  <Input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="例如：DeepSeek"
                    className="h-9 text-[13px]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">API 密钥 (API Key)</label>
                  <div className="relative">
                    <Input
                      type={showNewKey ? 'text' : 'password'}
                      value={newApiKey}
                      onChange={(e) => setNewApiKey(e.target.value)}
                      placeholder="sk-..."
                      className="h-9 pr-9 text-[13px]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewKey((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showNewKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">接口地址 (Base URL)</label>
                <Input
                  value={newBaseUrl}
                  onChange={(e) => setNewBaseUrl(e.target.value)}
                  placeholder="https://api.deepseek.com/v1"
                  className="h-9 font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  初始模型列表（逗号分隔，保存后也可一键从接口拉取）
                </label>
                <Input
                  value={newModelsText}
                  onChange={(e) => setNewModelsText(e.target.value)}
                  placeholder="deepseek-chat, deepseek-reasoner"
                  className="h-9 font-mono text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                {groups.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>
                    取消
                  </Button>
                )}
                <Button size="sm" onClick={() => void handleCreateProvider()} disabled={savingNew}>
                  <Sparkles className="h-3.5 w-3.5" />
                  {savingNew ? '保存中…' : '保存并启用'}
                </Button>
              </div>
            </div>
          </div>
        ) : activeGroup ? (
          <div className="space-y-5">
            {/* Provider Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={cn(
                    'flex h-10 w-10 items-center justify-center rounded-xl text-xs font-bold',
                    getProviderBadge(activeGroup.name).badgeClass
                  )}
                >
                  {getProviderBadge(activeGroup.name).short}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">{activeGroup.name}</h3>
                    {activeGroup.has_api_key && (
                      <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                        已配置密钥
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-xs text-[var(--text-muted)]">
                    {activeGroup.base_url || '未设置接口地址'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleDeleteGroup(activeGroup)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs transition-colors cursor-pointer',
                  confirmDeleteId === activeGroup.id
                    ? 'bg-[var(--danger)] font-medium text-white'
                    : 'text-[var(--text-muted)] hover:bg-[var(--danger)]/10 hover:text-[var(--danger)]'
                )}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{confirmDeleteId === activeGroup.id ? '确认删除？' : '移除服务商'}</span>
              </button>
            </div>

            {/* Connection Config Card */}
            <div className="space-y-3.5 rounded-xl bg-[var(--bg-surface)] p-4">
              <div className="grid gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">显示名称</label>
                  <Input
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="h-9 text-[13px]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">
                    API 密钥 {activeGroup.has_api_key ? '（留空保持不变）' : ''}
                  </label>
                  <div className="relative">
                    <Input
                      type={showEditKey ? 'text' : 'password'}
                      value={editApiKey}
                      onChange={(e) => setEditApiKey(e.target.value)}
                      placeholder={activeGroup.has_api_key ? '••••••••••••••••' : 'sk-...'}
                      className="h-9 pr-9 text-[13px]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEditKey((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showEditKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--text-secondary)]">接口地址 (Base URL)</label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    value={editBaseUrl}
                    onChange={(e) => setEditBaseUrl(e.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    className="h-9 flex-1 font-mono text-xs"
                  />
                  <Button
                    size="sm"
                    onClick={() => void handleSaveConnection()}
                    disabled={!isEditDirty || savingEdit}
                    className="h-9 shrink-0 px-4"
                  >
                    {savingEdit ? '保存中…' : '保存更改'}
                  </Button>
                </div>
              </div>
            </div>

            {/* Models Section */}
            <div className="space-y-3 rounded-xl bg-[var(--bg-surface)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                    可用模型 ({(activeGroup.models || []).length})
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">点击任意模型立即设为当前对话默认模型</div>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={fetchingId === activeGroup.id}
                  onClick={() => void handleFetchRemote(activeGroup)}
                >
                  <CloudDownload className="h-3.5 w-3.5" />
                  {fetchingId === activeGroup.id ? '拉取中…' : '从接口拉取模型'}
                </Button>
              </div>

              {/* Active Models List */}
              {(activeGroup.models || []).length > 0 ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {(activeGroup.models || []).map((m) => {
                    const isCurrent = m === modelsData.current;
                    return (
                      <div
                        key={m}
                        onClick={() => void switchModel(m)}
                        className={cn(
                          'group flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 transition-all cursor-pointer',
                          isCurrent
                            ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/45'
                            : 'bg-[var(--bg-base)] hover:bg-[var(--bg-elevated)]'
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={cn(
                              'h-2 w-2 shrink-0 rounded-full',
                              isCurrent ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                            )}
                          />
                          <span
                            className={cn(
                              'truncate font-mono text-xs',
                              isCurrent
                                ? 'font-semibold text-[var(--accent-hover)]'
                                : 'text-[var(--text-primary)]'
                            )}
                            title={m}
                          >
                            {m}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {isCurrent && (
                            <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-fg)]">
                              当前使用
                            </span>
                          )}
                          <button
                            type="button"
                            title="移除模型"
                            onClick={(e) => {
                              e.stopPropagation();
                              void toggleModelInGroup(activeGroup, m, false);
                            }}
                            className="rounded p-1 text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--danger)]/10 hover:text-[var(--danger)] group-hover:opacity-100 cursor-pointer"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl bg-[var(--bg-base)] py-5 text-center text-xs text-[var(--text-muted)]">
                  暂无模型，可点击右上角「从接口拉取模型」或在下方手动添加
                </div>
              )}

              {/* Inline Manual Add */}
              <div className="flex items-center gap-2 pt-1">
                <Input
                  value={inlineModelInput}
                  onChange={(e) => setInlineModelInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddInlineModel();
                    }
                  }}
                  placeholder="手动输入模型 ID（如 deepseek-chat）回车添加…"
                  className="h-9 flex-1 font-mono text-xs"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleAddInlineModel()}
                  disabled={!inlineModelInput.trim()}
                  className="h-9 shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" /> 添加
                </Button>
              </div>

              {/* Remote Fetched Picker */}
              {activeFetched.length > 0 && (
                <div className="space-y-2 rounded-xl bg-[var(--bg-base)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                      <input
                        type="text"
                        value={remoteFilter}
                        onChange={(e) => setRemoteFilter(e.target.value)}
                        placeholder={`筛选远端模型（共 ${activeFetched.length} 个）…`}
                        className="w-full rounded-lg bg-[var(--bg-surface)] py-1.5 pl-8 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/25"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setFetchedModels((prev) => {
                          const next = { ...prev };
                          delete next[activeGroup.id];
                          return next;
                        })
                      }
                      className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      收起
                    </button>
                  </div>
                  <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                    {filteredRemote.map((rm) => {
                      const added = (activeGroup.models || []).includes(rm);
                      return (
                        <button
                          key={rm}
                          type="button"
                          onClick={() => void toggleModelInGroup(activeGroup, rm, !added)}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer',
                            added
                              ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-hover)]'
                              : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          )}
                        >
                          {added ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3 opacity-60" />}
                          <span>{rm}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
