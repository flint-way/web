import React, { createContext, useContext, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { Check, ChevronDown, ChevronUp, Copy, Eye } from 'lucide-react';
import { useUIStore } from '@/store/useFlintwayStore';
import { cn } from '@/lib/utils';

const PREVIEWABLE_LANGS = new Set(['html', 'htm', 'svg', 'mermaid']);
const COLLAPSE_LINE_THRESHOLD = 24;

const MarkdownOptionsContext = createContext({ streaming: false, disableCollapse: false });

function extractNodeText(node: React.ReactNode): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(extractNodeText).join('');
  if (React.isValidElement(node)) {
    const p = node.props as { children?: React.ReactNode };
    return extractNodeText(p.children);
  }
  return '';
}

function CodeBlock({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement> & { children?: React.ReactNode }) {
  const { previewArtifactCode } = useUIStore();
  const { streaming: isStreaming, disableCollapse } = useContext(MarkdownOptionsContext);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const match = /language-([\w-]+)/.exec(className || '');
  const lang = (match?.[1] || '').toLowerCase();
  const isInline = !match && !String(children).includes('\n');

  if (isInline) {
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  }

  const rawCode = extractNodeText(children).replace(/\n$/, '');
  const lineCount = rawCode ? rawCode.split('\n').length : 0;
  const isLong = !disableCollapse && lineCount > COLLAPSE_LINE_THRESHOLD;
  const collapsed = isLong && !expanded && !isStreaming;

  const handleCopy = () => {
    void navigator.clipboard.writeText(rawCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const canPreview = PREVIEWABLE_LANGS.has(lang);

  return (
    <div className="group/code relative my-3.5 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] shadow-[var(--shadow-card)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-code-header)] px-3.5 py-1.5 text-[11px] text-[var(--text-muted)]">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-wider">{lang || 'code'}</span>
          {lineCount > 1 && (
            <span className="font-mono text-[10px] opacity-70">{lineCount} 行</span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {isLong && expanded && !isStreaming && (
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <ChevronUp className="h-3 w-3" /> 收起
            </button>
          )}
          {canPreview && (
            <button
              type="button"
              onClick={() => previewArtifactCode(rawCode)}
              title="在右侧 Artifact 面板实时预览"
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--accent-hover)] transition-colors hover:bg-[var(--accent-soft)] cursor-pointer"
            >
              <Eye className="h-3 w-3" /> 预览
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-[var(--success)]" /> 已复制
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" /> 复制
              </>
            )}
          </button>
        </div>
      </div>
      <div className="relative">
        <pre
          className={cn(
            'overflow-x-auto p-3.5 text-[13px] leading-relaxed',
            collapsed && 'max-h-[340px] overflow-hidden'
          )}
        >
          <code className={className} {...props}>
            {children}
          </code>
        </pre>
        {collapsed && (
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-center bg-gradient-to-t from-[var(--bg-code)] via-[var(--bg-code)]/90 to-transparent pb-2.5 pt-12">
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1 text-[11px] font-medium text-[var(--text-primary)] shadow-sm transition-colors hover:border-[var(--accent)]/60 hover:text-[var(--accent-hover)] cursor-pointer"
            >
              <ChevronDown className="h-3 w-3" />
              <span>展开全部 {lineCount} 行</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export const MarkdownRenderer = React.memo(function MarkdownRenderer({
  content,
  streaming,
  disableCollapse,
}: {
  content: string;
  streaming?: boolean;
  disableCollapse?: boolean;
}) {
  return (
    <MarkdownOptionsContext.Provider
      value={{ streaming: Boolean(streaming), disableCollapse: Boolean(disableCollapse) }}
    >
      <div className={cn('markdown-body text-[14px] leading-7', streaming && 'markdown-streaming')}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeHighlight]}
          components={{
            code: CodeBlock,
            table: ({ children, ...props }) => (
              <div className="my-3 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]">
                <table className="w-full border-collapse text-left text-[13px]" {...props}>
                  {children}
                </table>
              </div>
            ),
          }}
        >
          {content}
        </ReactMarkdown>
      </div>
    </MarkdownOptionsContext.Provider>
  );
});
