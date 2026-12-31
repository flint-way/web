# web 能力清单与远程 MCP 诚实降级

web 是纯浏览器 wasm 形态。做不到的事标「需桌面端」，有条件能做的
写清条件，不假装全支持。清单单一事实源：
`frontend/src/lib/capabilities.ts`（设置页「能力清单」同源渲染），
系统提示（`internal/runtime`）口径与之一致。

## 需桌面端运行

- 定时任务 / cron 自动化：页面关闭即停，无常驻调度器。
- 本地 stdio MCP：要拉起本机子进程，浏览器沙箱做不到；
  设置页校验层直接判「需桌面端」，不给硬凑入口。
- 本地文件 / 命令类工具、后台主动唤醒与推送、跨设备历史、
  系统钥匙串（DPAPI/Keychain）凭据保管。

## 远程 MCP：仅 CORS + PKCE

- 只支持 Streamable HTTP 远程 MCP，且服务端须开启 CORS 并走
  OAuth 2.1 PKCE（S256）；不支持 plain 挑战、不提供静态密钥
  直填、地址不接受内嵌账号密码、明文 http 拒绝（localhost 除外）。
- 发现顺序：`/.well-known/oauth-protected-resource` →
  `/.well-known/oauth-authorization-server`；CORS 不通或不支持
  S256 时人话报错并指路桌面端，不回退到静态凭据。
- 工具执行通道接通 wasm 前，设置页只完成授权与 token 保管，
  明示「不假装已挂载工具」。

## token 保管

- 默认纯内存（`frontend/src/lib/oauthToken.ts` 的
  `OAuthTokenVault`）：不落 localStorage、不落 IndexedDB，
  刷新即失效；启动时清掉 localStorage 里历史遗留的同前缀键。
- 仅用户显式勾选「在本标签页会话内记住」才写 sessionStorage，
  勾选处同时明示风险：同源脚本可读、关闭标签页清除、共享
  电脑勿勾。取消勾选/清除按钮同步清 session 副本。
- PKCE verifier 跨授权重定向暂存 sessionStorage（非 token），
  换 token 后立即删除；回调校验 state 后清 URL 参数。

## 自填代理警示

网页抓取代理与远程 MCP 代理只要非空就明示：代理可见经它转发
的全部请求，包括 Authorization 头里的 token 与对话内容。
远程 MCP 经代理连接前还须显式勾选确认；代理地址不保存。
