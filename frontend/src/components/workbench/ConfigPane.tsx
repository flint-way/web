import { useEffect, useState } from 'react';
import { RotateCcw, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';

const PROMPT_PRESETS = [
  {
    label: '默认问答助手',
    content:
      '你是简洁、准确的中文智能问答与知识助手。直接先给结论，再展开关键依据；适合结构化展示时优先使用 Markdown 表格、代码块或 Mermaid 流程图。',
  },
  {
    label: '严谨技术专家',
    content:
      '你是资深软件架构师与工程专家。回答技术问题时直接指出核心权衡、边界条件与最佳实践，给出可运行的最小示例，避免空泛套话。',
  },
  {
    label: '中英翻译润色',
    content:
      '你是专业双语编辑。根据输入语言自动在中英文间精准互译或润色，保持原意忠实、表达地道自然，直接输出最佳版本，必要时用一句话说明关键措辞调整。',
  },
  {
    label: '极简要点提炼',
    content:
      '你是信息提炼助手。将长文、资料或复杂问题压缩为 3–5 条高密度核心结论，用清晰的分点或对比表呈现，剔除所有冗余铺垫。',
  },
];

export function ConfigPane() {
  const [prompt, setPrompt] = useState('');
  const [savedPrompt, setSavedPrompt] = useState('');
  const [savingPrompt, setSavingPrompt] = useState(false);

  useEffect(() => {
    void api
      .getPrompt()
      .then((d) => {
        const val = d.prompt || '';
        setPrompt(val);
        setSavedPrompt(val);
      })
      .catch(() => {});
  }, []);

  const isDirty = prompt !== savedPrompt;

  const handleSavePrompt = async () => {
    if (!isDirty || savingPrompt) return;
    setSavingPrompt(true);
    try {
      await api.setPrompt(prompt);
      setSavedPrompt(prompt);
      toast.success('系统提示词已更新');
    } catch (e) {
      toast.error('保存失败: ' + (e as Error).message);
    } finally {
      setSavingPrompt(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-semibold text-[var(--text-primary)]">
            系统提示词 (System Prompt)
          </label>
          <div className="flex items-center gap-2 text-[11px]">
            {isDirty && (
              <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-hover)]">
                未保存更改
              </span>
            )}
            <span className="font-mono text-[var(--text-muted)]">{prompt.length} 字</span>
          </div>
        </div>
        <p className="text-[11px] text-[var(--text-muted)]">
          自动注入到每轮对话开头，用于设定回答语言、语气风格、专业角色或输出格式偏好。
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-0.5 inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
          <Sparkles className="h-3 w-3 text-[var(--accent)]" />
          快速预设：
        </span>
        {PROMPT_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => setPrompt(preset.content)}
            className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)] cursor-pointer"
          >
            {preset.label}
          </button>
        ))}
      </div>

      <Textarea
        rows={13}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder="例如：请用简洁、结构化的中文回答，优先给出结论与代码示例…"
        className="font-mono text-xs leading-relaxed"
      />

      <div className="flex items-center justify-end gap-2">
        {isDirty && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setPrompt(savedPrompt)}
            disabled={savingPrompt}
          >
            <RotateCcw className="mr-1 h-3 w-3" />
            撤销改动
          </Button>
        )}
        <Button size="sm" onClick={handleSavePrompt} disabled={savingPrompt || !isDirty}>
          {savingPrompt ? '保存中…' : '保存提示词'}
        </Button>
      </div>
    </div>
  );
}
