import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, CornerDownLeft, FileText, Loader2, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import { formatFileSize } from '@flint-way/utils';
import { api } from '@/lib/api';
import { useChatStore, useUIStore } from '@/store/useFlintwayStore';
import { cn } from '@/lib/utils';
import type { KnowledgeDocSummary, KnowledgeSearchHit } from '@/lib/types';

export function KnowledgePane() {
  const { insertIntoComposer, setActiveView } = useUIStore();
  const { setUseKnowledge } = useChatStore();
  const [docs, setDocs] = useState<KnowledgeDocSummary[]>([]);
  const [totalChunks, setTotalChunks] = useState(0);
  const [mode, setMode] = useState<'embedding' | 'tfidf'>('tfidf');
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // 快速粘贴笔记
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteName, setNoteName] = useState('');
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // 检索测试
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<KnowledgeSearchHit[] | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadList = useCallback(async () => {
    try {
      const res = await api.listKnowledge();
      setDocs(res.documents || []);
      setTotalChunks(res.total_chunks || 0);
      setMode(res.mode || 'tfidf');
    } catch (e) {
      toast.error('加载知识库失败: ' + (e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const handleUploadFiles = useCallback(async (fileList: File[]) => {
    if (!fileList.length) return;
    setUploading(true);
    try {
      const res = await api.uploadKnowledgeFiles(fileList);
      setDocs(res.documents || []);
      setTotalChunks(res.total_chunks || 0);
      setMode(res.mode || 'tfidf');
      const okCount = res.uploaded?.length || 0;
      if (okCount > 0) {
        toast.success(`已导入 ${okCount} 篇文档到全局知识库`);
      }
      if (res.skipped && res.skipped.length > 0) {
        toast.warning(res.skipped.join('；'));
      }
    } catch (e) {
      toast.error('导入失败: ' + (e as Error).message);
    } finally {
      setUploading(false);
    }
  }, []);

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteText.trim()) return;
    setSavingNote(true);
    try {
      const res = await api.addKnowledgeText(noteName.trim() || 'quick-note.md', noteText);
      setDocs(res.documents || []);
      setTotalChunks(res.total_chunks || 0);
      setMode(res.mode || 'tfidf');
      setNoteName('');
      setNoteText('');
      setNoteOpen(false);
      toast.success('已保存笔记到全局知识库');
    } catch (err) {
      toast.error('保存失败: ' + (err as Error).message);
    } finally {
      setSavingNote(false);
    }
  };

  const handleDelete = async (doc: KnowledgeDocSummary) => {
    if (confirmDeleteId !== doc.id) {
      setConfirmDeleteId(doc.id);
      setTimeout(() => {
        setConfirmDeleteId((cur) => (cur === doc.id ? null : cur));
      }, 3000);
      return;
    }
    setConfirmDeleteId(null);
    try {
      const res = await api.deleteKnowledgeDoc(doc.id);
      setDocs(res.documents || []);
      setTotalChunks(res.total_chunks || 0);
      toast.success(`已从知识库移除 ${doc.name}`);
    } catch (e) {
      toast.error('删除失败: ' + (e as Error).message);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) {
      setHits(null);
      return;
    }
    setSearching(true);
    try {
      const res = await api.searchKnowledge(query.trim(), 5);
      setHits(res.results || []);
    } catch (err) {
      toast.error('检索失败: ' + (err as Error).message);
    } finally {
      setSearching(false);
    }
  };

  const handleQuoteHit = (hit: KnowledgeSearchHit) => {
    const excerpt = hit.text.trim().replace(/\s+/g, ' ').slice(0, 220);
    setUseKnowledge(true);
    setActiveView('chat');
    insertIntoComposer(`请结合知识库《${hit.source}》中的片段回答：\n> ${excerpt}\n\n我的问题是：`);
    toast.success('已引用片段并开启知识库优先');
  };

  return (
    <div data-knowledge-dropzone="true" className="flex h-full flex-col gap-3 text-xs">
      {/* 状态概要 */}
      <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2">
        <div className="flex items-center gap-2 text-[var(--text-secondary)]">
          <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>
            <strong className="text-[var(--text-primary)]">{docs.length}</strong> 篇文档 ·{' '}
            <strong className="text-[var(--text-primary)]">{totalChunks}</strong> 个切片
          </span>
        </div>
        <span
          title={mode === 'embedding' ? '使用向量 Embedding 检索' : '未配置 Embedding Key，自动使用离线 TF-IDF 检索'}
          className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]"
        >
          {mode === 'embedding' ? 'Embedding' : '离线 TF-IDF'}
        </span>
      </div>

      {/* 拖拽 / 点击上传区 */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragOver(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragOver(false);
          const dropped = Array.from(e.dataTransfer.files || []);
          if (dropped.length) void handleUploadFiles(dropped);
        }}
        className={cn(
          'rounded-xl border border-dashed p-3.5 text-center transition-colors',
          dragOver
            ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
            : 'border-[var(--border-subtle)] bg-[var(--bg-base)]/70 hover:border-[var(--accent)]/60'
        )}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".pdf,.md,.markdown,.txt,.json,.csv,.tsv,.yaml,.yml,.xml,.html,.log"
          className="hidden"
          onChange={(e) => {
            const list = Array.from(e.target.files || []);
            e.target.value = '';
            if (list.length) void handleUploadFiles(list);
          }}
        />
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">
            拖拽 PDF / Markdown / TXT 到此，或
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="ml-1 font-medium text-[var(--accent)] hover:underline cursor-pointer"
            >
              点击选择
            </button>
          </div>
          <div className="text-[10px] text-[var(--text-muted)]">
            仅提取纯文本建立索引，不保留原始文件
          </div>
        </div>
      </div>

      {/* 操作栏：快速粘贴笔记 */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-[var(--text-muted)]">已索引文档</span>
        <button
          type="button"
          onClick={() => setNoteOpen((v) => !v)}
          className={cn(
            'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] transition-colors cursor-pointer',
            noteOpen
              ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
              : 'border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          )}
        >
          <Plus className="h-3 w-3" />
          <span>{noteOpen ? '收起笔记' : '粘贴笔记'}</span>
        </button>
      </div>

      {noteOpen && (
        <form
          onSubmit={(e) => void handleAddNote(e)}
          className="space-y-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg-base)] p-3"
        >
          <input
            type="text"
            value={noteName}
            onChange={(e) => setNoteName(e.target.value)}
            placeholder="文档名（如 api-spec.md）"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <textarea
            rows={4}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="粘贴 Markdown 或纯文本知识片段…"
            className="w-full resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setNoteOpen(false)}
              className="rounded-md px-2.5 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={savingNote || !noteText.trim()}
              className="rounded-md bg-[var(--accent)] px-3 py-1 text-[11px] font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer"
            >
              {savingNote ? '索引中…' : '保存并索引'}
            </button>
          </div>
        </form>
      )}

      {/* 检索测试 */}
      {docs.length > 0 && (
        <form onSubmit={(e) => void handleSearch(e)} className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!e.target.value.trim()) setHits(null);
              }}
              placeholder="测试知识库检索命中…"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] py-1.5 pl-7 pr-7 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setHits(null);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          <button
            type="submit"
            disabled={searching || !query.trim()}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
          >
            {searching ? '检索中' : '测试'}
          </button>
        </form>
      )}

      {/* 检索结果预览 */}
      {hits !== null && (
        <div className="space-y-1.5 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/30 p-2.5">
          <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
            <span className="font-medium">检索命中（{hits.length} 条）</span>
            <button
              type="button"
              onClick={() => setHits(null)}
              className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              关闭
            </button>
          </div>
          {hits.length === 0 ? (
            <div className="py-1 text-[11px] text-[var(--text-muted)]">未匹配到相关片段</div>
          ) : (
            <div className="max-h-44 space-y-1.5 overflow-y-auto">
              {hits.map((h, i) => (
                <div
                  key={`${h.source}-${h.index}-${i}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                    <span className="truncate font-medium text-[var(--accent)]">{h.source}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="font-mono">{Math.round(h.score * 100)}%</span>
                      <button
                        type="button"
                        onClick={() => handleQuoteHit(h)}
                        title="将此片段带入输入框提问"
                        className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-hover)] transition-colors hover:bg-[var(--accent-soft)] cursor-pointer"
                      >
                        <CornerDownLeft className="h-2.5 w-2.5" />
                        引用提问
                      </button>
                    </div>
                  </div>
                  <p className="line-clamp-3 whitespace-pre-wrap text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {h.text}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 文档列表 */}
      <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
        {loading ? (
          <div className="flex items-center justify-center py-8 text-[var(--text-muted)]">
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
            加载中…
          </div>
        ) : docs.length === 0 ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/50 px-4 py-7 text-center leading-relaxed text-[var(--text-muted)]">
            上传 PDF / Markdown / TXT 或粘贴笔记后，助手在任意对话中都能自动检索引用，也可点击输入框「知识库」按钮强制优先参考。
          </div>
        ) : (
          docs.map((doc) => {
            const confirmingDel = confirmDeleteId === doc.id;
            return (
              <div
                key={doc.id}
                className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3 transition-colors hover:border-[var(--border-strong)]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <span className="truncate font-medium text-[var(--text-primary)]" title={doc.name}>
                      {doc.name}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDelete(doc)}
                    title={confirmingDel ? '再次点击确认移除' : '从知识库移除'}
                    className={cn(
                      'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] transition-colors cursor-pointer',
                      confirmingDel
                        ? 'bg-[var(--danger)]/15 text-[var(--danger)] hover:bg-[var(--danger)]/25'
                        : 'text-[var(--text-muted)] opacity-70 hover:bg-[var(--bg-hover)] hover:text-[var(--danger)] group-hover:opacity-100'
                    )}
                  >
                    {confirmingDel ? '确认?' : <Trash2 className="h-3 w-3" />}
                  </button>
                </div>
                {doc.preview && (
                  <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                    {doc.preview}
                  </p>
                )}
                <div className="mt-2 flex items-center gap-2 text-[10px] text-[var(--text-muted)]">
                  <span>{doc.chunks} 切片</span>
                  <span>·</span>
                  <span>{doc.chars.toLocaleString()} 字</span>
                  <span>·</span>
                  <span>{formatFileSize(doc.size_bytes)}</span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
