import heroResearchUrl from './hero-research.svg';
import heroWriteUrl from './hero-write.svg';
import heroKnowledgeUrl from './hero-knowledge.svg';
import heroPlanUrl from './hero-plan.svg';

export { heroResearchUrl, heroWriteUrl, heroKnowledgeUrl, heroPlanUrl };

export interface IconProps {
  className?: string;
}

/** 新建对话（温暖火石加号气泡） */
export function IconNewChat({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7A2.5 2.5 0 0 1 16.5 16H11l-4 3.2a.6.6 0 0 1-1-.47V16H7.5A2.5 2.5 0 0 1 5 13.5v-7Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <path
        d="M12 7.5v5M9.5 10h5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 搜索（双色镜片） */
export function IconSearch({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle
        cx="11"
        cy="11"
        r="6.5"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path d="M16 16l4 4" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
    </svg>
  );
}

/** 快捷命令（双色键帽） */
export function IconCommand({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect
        x="3.5"
        y="4.5"
        width="17"
        height="15"
        rx="4"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path
        d="M8 9.5l2.5 2.5L8 14.5M12.5 14.5h3.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 系统提示词（双色人设卷轴） */
export function IconPrompt({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect
        x="5"
        y="3.5"
        width="14"
        height="17"
        rx="3"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path
        d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 模型配置（双色芯片核心） */
export function IconModels({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect
        x="6.5"
        y="6.5"
        width="11"
        height="11"
        rx="2.5"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <rect x="9.75" y="9.75" width="4.5" height="4.5" rx="1" fill="currentColor" fillOpacity="0.7" />
      <path
        d="M9.5 3.5v3M14.5 3.5v3M9.5 17.5v3M14.5 17.5v3M3.5 9.5h3M3.5 14.5h3M17.5 9.5h3M17.5 14.5h3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 外观与设置（双色调音滑块） */
export function IconSettings({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M4.5 7h15M4.5 12h15M4.5 17h15"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeOpacity="0.45"
      />
      <circle cx="9" cy="7" r="2.3" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="15.5" cy="12" r="2.3" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="10.5" cy="17" r="2.3" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  );
}

/** 知识库（双色翻开书卷） */
export function IconKnowledge({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M4 6.5A2.5 2.5 0 0 1 6.5 4H11a1.5 1.5 0 0 1 1 1.4V19a2 2 0 0 0-2-2H6.5A2.5 2.5 0 0 1 4 14.5v-8Z"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="M20 6.5A2.5 2.5 0 0 0 17.5 4H13a1.5 1.5 0 0 0-1 1.4V19a2 2 0 0 1 2-2h3.5a2.5 2.5 0 0 0 2.5-2.5v-8Z"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Artifact 画布预览（双色星芒画板） */
export function IconArtifact({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect
        x="3.5"
        y="4.5"
        width="17"
        height="15"
        rx="3"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path
        d="M12 8.2l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9.9-2.4Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** 导出与分享 */
export function IconExport({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 14.5v2.5A2.5 2.5 0 0 0 7.5 19.5h9a2.5 2.5 0 0 0 2.5-2.5v-2.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M12 4.5v10M8.5 8l3.5-3.5L15.5 8"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 侧栏切换 */
export function IconSidebarToggle({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" stroke="currentColor" strokeWidth="1.7" />
      <path d="M9 4.5v15" stroke="currentColor" strokeWidth="1.7" />
      <rect x="4.5" y="5.5" width="4" height="13" rx="1.5" fill="currentColor" fillOpacity="0.18" />
    </svg>
  );
}

/** 亮色太阳 */
export function IconSun({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="4.2" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M12 3.2v2.2M12 18.6v2.2M3.2 12h2.2M18.6 12h2.2M5.8 5.8l1.6 1.6M16.6 16.6l1.6 1.6M18.2 5.8l-1.6 1.6M7.4 16.6l-1.6 1.6"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 深色弯月 */
export function IconMoon({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M19.2 14.3A7.5 7.5 0 0 1 9.7 4.8a7.5 7.5 0 1 0 9.5 9.5Z"
        fill="currentColor"
        fillOpacity="0.2"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 附件回形针 */
export function IconAttach({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M16.5 8.5l-6.8 6.8a2.2 2.2 0 0 1-3.1-3.1l7.4-7.4a3.7 3.7 0 0 1 5.2 5.2l-7.8 7.8a5.2 5.2 0 0 1-7.4-7.4l6.5-6.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 深度思考（温暖双色思维火花） */
export function IconThinking({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M12 3.5a6.5 6.5 0 0 0-3.8 11.75c.6.45.95 1.1.95 1.85v.4h5.7v-.4c0-.75.35-1.4.95-1.85A6.5 6.5 0 0 0 12 3.5Z"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path d="M9.5 20.2h5M10 17.5h4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M12 7.2v3.6M10.2 9h3.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** 联网搜索（语义钴蓝双色地球镜） */
export function IconWebSearch({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="11" cy="11" r="6.8" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.7" />
      <ellipse cx="11" cy="11" rx="3.1" ry="6.8" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4.6 11h12.8M16.2 16.2l3.8 3.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

/** 网页正文阅读 */
export function IconWebFetch({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="4" y="4.5" width="16" height="15" rx="3" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.7" />
      <path d="M4 9h16M8 13h8M8 16h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** 历史回退到输入框 */
export function IconRollback({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M8.5 7.5L4.5 11.5l4 4"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M5 11.5h9.5a4.5 4.5 0 1 1 0 9H12"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 重试刷新 */
export function IconRetry({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M19.5 4.5V9H15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 复制 */
export function IconCopy({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="9" y="9" width="10.5" height="10.5" rx="2.5" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="M15 9V6.8A2.3 2.3 0 0 0 12.7 4.5H6.8A2.3 2.3 0 0 0 4.5 6.8v5.9A2.3 2.3 0 0 0 6.8 15H9"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 时间查询 */
export function IconClock({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="8" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.7" />
      <path d="M12 7.5V12l3 2" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 提问确认 */
export function IconAskUser({ className = 'h-4 w-4' }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7A2.5 2.5 0 0 1 16.5 16H11l-4 3.2a.6.6 0 0 1-1-.47V16H7.5A2.5 2.5 0 0 1 5 13.5v-7Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="M10.2 8.7a1.9 1.9 0 0 1 3.6.7c0 1.2-1.8 1.5-1.8 2.4"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <circle cx="12" cy="13.8" r="0.9" fill="currentColor" />
    </svg>
  );
}
