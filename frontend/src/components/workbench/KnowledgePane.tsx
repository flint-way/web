import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, FileText, Loader2, Plus, Search, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { formatFileSize } from '@flint-way/utils';
import { api } from '@/lib/api';
import type { KnowledgeDocSummary, KnowledgeSearchHit } from '@/lib/types';

export function KnowledgePane() {
  const [docs, setDocs] = useState<KnowledgeDocSummary[]>([]);
  const [totalChunks, setTotalChunks] = useState(0);
  const [mode, setMode] = useState<'embedding' | 'tfidf'>('tfidf');
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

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

  return (
    <div className="flex h-full flex-col gap-3 text-xs">
      {/* 状态概要 */}
      <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2">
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
        className={`rounded-lg border border-dashed p-3 text-center transition-colors ${
          dragOver
            ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 hover:border-[var(--accent)]/60'
        }`}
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
          {uploading ? (
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
          ) : (
            <Upload className="h-4 w-4 text-[var(--text-muted)]" />
          )}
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
            仅提取纯文本与元数据持久化为 JSON，不保留原始文件
          </div>
        </div>
      </div>

      {/* 操作栏：快速粘贴笔记 */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-[var(--text-muted)]">已索引文档（跨会话共享）</span>
        <button
          type="button"
          onClick={() => setNoteOpen((v) => !v)}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <Plus className="h-3 w-3" />
          <span>{noteOpen ? '收起笔记' : '粘贴笔记'}</span>
        </button>
      </div>

      {noteOpen && (
        <form
          onSubmit={(e) => void handleAddNote(e)}
          className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5"
        >
          <input
            type="text"
            value={noteName}
            onChange={(e) => setNoteName(e.target.value)}
            placeholder="文档名（如 api-spec.md）"
            className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <textarea
            rows={4}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="粘贴 Markdown 或纯文本知识片段…"
            className="w-full resize-none rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setNoteOpen(false)}
              className="rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={savingNote || !noteText.trim()}
              className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer"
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
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!e.target.value.trim()) setHits(null);
              }}
              placeholder="测试知识库检索命中…"
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] py-1 pl-7 pr-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={searching || !query.trim()}
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
          >
            {searching ? '检索中' : '测试'}
          </button>
        </form>
      )}

      {/* 检索结果预览 */}
      {hits !== null && (
        <div className="space-y-1.5 rounded-lg border border-[var(--accent)]/30 bg-[var(--accent-soft)]/25 p-2">
          <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
            <span>检索命中（{hits.length} 条）</span>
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
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                    <span className="truncate font-medium text-[var(--accent)]">{h.source}</span>
                    <span>相关度 {h.score.toFixed(3)}</span>
                  </div>
                  <p className="line-clamp-3 whitespace-pre-wrap text-[11px] text-[var(--text-secondary)]">
                    {h.text}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 文档列表 */}
      <div className="flex-1 space-y-1.5 overflow-y-auto pr-0.5">
        {loading ? (
          <div className="flex items-center justify-center py-8 text-[var(--text-muted)]">
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            加载中…
          </div>
        ) : docs.length === 0 ? (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 px-3 py-6 text-center text-[var(--text-muted)]">
            暂无知识库文档。上传后模型可在任意会话按需调用 <code className="font-mono">search_knowledge</code> 检索，或开启输入框「查知识库」强制优先引用。
          </div>
        ) : (
          docs.map((doc) => (
            <div
              key={doc.id}
              className="group rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2.5 transition-colors hover:border-[var(--accent)]/40"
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
                  title="从知识库删除"
                  className="shrink-0 rounded p-1 text-[var(--text-muted)] opacity-70 hover:bg-[var(--bg-hover)] hover:text-[var(--danger)] group-hover:opacity-100 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
              {doc.preview && (
                <p className="mt-1 line-clamp-2 text-[11px] text-[var(--text-muted)]">{doc.preview}</p>
              )}
              <div className="mt-1.5 flex items-center gap-2 text-[10px] text-[var(--text-muted)]">
                <span>{doc.chunks} 切片</span>
                <span>·</span>
                <span>{doc.chars.toLocaleString()} 字</span>
                <span>·</span>
                <span>{formatFileSize(doc.size_bytes)}</span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
