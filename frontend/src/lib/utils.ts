import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatMaybeJSON(s: string): string {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
}

export function fmtClock(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

export function fmtStepDur(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function extractToolFileTarget(
  name: string,
  args?: string
): { path: string; startLine: number | null; endLine: number | null } | null {
  if (name !== 'read_file' && name !== 'file_info') return null;
  if (!args) return null;
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(args);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const rawPath =
    typeof obj.path === 'string'
      ? obj.path
      : typeof obj.file_path === 'string'
      ? obj.file_path
      : '';
  const p = rawPath.trim().replace(/\\/g, '/');
  if (!p) return null;
  const startLine = Number(obj.start_line) > 0 ? Math.floor(Number(obj.start_line)) : null;
  const endLine = Number(obj.end_line) > 0 ? Math.floor(Number(obj.end_line)) : null;
  return { path: p, startLine, endLine };
}

export function toolMeta(name: string): { label: string; category: string; expandable: boolean } {
  const map: Record<string, { label: string; category: string; expandable: boolean }> = {
    search: { label: '联网搜索', category: 'web_search', expandable: true },
    web_search: { label: '联网搜索', category: 'web_search', expandable: true },
    web_fetch: { label: '阅读网页', category: 'web_fetch', expandable: true },
    search_knowledge: { label: '检索知识库', category: 'rag', expandable: true },
    get_time: { label: '获取当前时间', category: 'time', expandable: false },
    update_steps: { label: '整理执行步骤', category: 'plan', expandable: false },
    todo_write: { label: '整理执行步骤', category: 'plan', expandable: false },
    ask_user: { label: '等待用户确认', category: 'hitl', expandable: false },
    ask_user_question: { label: '向你确认', category: 'hitl', expandable: false },
    read_file: { label: '读取文件', category: 'fs', expandable: true },
    file_info: { label: '文件信息', category: 'fs', expandable: false },
    write_file: { label: '写入文件', category: 'fs', expandable: true },
    edit_file: { label: '编辑文件', category: 'fs', expandable: true },
    delete_file: { label: '删除文件', category: 'fs', expandable: false },
    mkdir: { label: '创建目录', category: 'fs', expandable: false },
    list_dir: { label: '列出目录', category: 'fs', expandable: true },
    find_files: { label: '查找文件', category: 'search', expandable: true },
    grep_search: { label: '代码检索', category: 'search', expandable: true },
    run_command: { label: '执行命令', category: 'exec', expandable: true },
  };
  return map[name] || { label: name, category: 'tool', expandable: true };
}

function formatCompactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^www\./i, '');
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
    const combined = host + path;
    return combined.length > 44 ? combined.slice(0, 42) + '…' : combined;
  } catch {
    const stripped = raw.replace(/^https?:\/\/(www\.)?/i, '');
    return stripped.length > 44 ? stripped.slice(0, 42) + '…' : stripped;
  }
}

export function toolBrief(args?: string, name?: string): string {
  if (!args) return '';
  try {
    const obj = JSON.parse(args) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return '';
    if (typeof obj.url === 'string' && obj.url.trim()) {
      return formatCompactUrl(obj.url.trim());
    }
    if (typeof obj.query === 'string' && obj.query.trim()) {
      const q = obj.query.trim();
      return q.length > 44 ? q.slice(0, 42) + '…' : q;
    }
    if (typeof obj.q === 'string' && obj.q.trim()) {
      const q = obj.q.trim();
      return q.length > 44 ? q.slice(0, 42) + '…' : q;
    }
    if (typeof obj.command === 'string') return obj.command.slice(0, 64);
    if (typeof obj.path === 'string') {
      const p = obj.path.replace(/\\/g, '/');
      if (name === 'read_file' && (obj.start_line || obj.end_line)) {
        return `${p}:${obj.start_line || 1}-${obj.end_line || ''}`;
      }
      return p.length > 52 ? '…' + p.slice(-50) : p;
    }
    if (typeof obj.file_path === 'string') return obj.file_path.replace(/\\/g, '/');
    if (typeof obj.pattern === 'string') return obj.pattern;
    const firstKey = Object.keys(obj)[0];
    if (firstKey) {
      const v = String(obj[firstKey]);
      if (/^https?:\/\//i.test(v)) return formatCompactUrl(v);
      return v.length > 44 ? v.slice(0, 42) + '…' : v;
    }
  } catch {
    if (/^https?:\/\//i.test(args.trim())) return formatCompactUrl(args.trim());
    return args.slice(0, 44);
  }
  return '';
}

export function summarizeOutput(text: string, maxLines = 6, maxChars = 600): string {
  if (!text) return '';
  const lines = text.split('\n');
  let out = lines.slice(0, maxLines).join('\n');
  if (out.length > maxChars) out = out.slice(0, maxChars) + '…';
  else if (lines.length > maxLines) out += `\n… (共 ${lines.length} 行)`;
  return out;
}

export function guessLangFromPath(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    go: 'go',
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    py: 'python',
    rs: 'rust',
    json: 'json',
    md: 'markdown',
    css: 'css',
    html: 'html',
    yml: 'yaml',
    yaml: 'yaml',
    sh: 'bash',
    ps1: 'powershell',
    sql: 'sql',
    toml: 'ini',
  };
  return map[ext] || 'plaintext';
}
