# `@deepseek-ai/dsh-desktop`

[English](README.md) | 中文

桌面应用：与 `dsh web` 所服务的同一套客户端组合，装进一个不绑定端口即可承载它的 Electron 外壳。

## What it is and is not

本应用是一个组装模块，不是新的能力层。它叠加与 Web 端相同的两层 bundle patch——[`dsh-base`](../../packages/bundle/base/README.md) 然后 [`dsh-web-app`](../../packages/bundle/web-app/README.md)——再加一层自己的 patch（[`cordis.patch.yml`](cordis.patch.yml)）移除浏览器载体。每一项 host 能力、每一个客户端插件、整份 `dsh.client` 名册都原封不动；没有任何包是专为这个端而存在的。

被移除的那些行原先做的事，改由 [`src/protocol.ts`](src/protocol.ts) 从进程内服务完成：

| Web 行 | 桌面端的替代 |
|---|---|
| `webserver`（HTTP 载体） | 注册的 `dsh://` scheme；不绑定 socket |
| `frontend-static`（dist 兜底） | 处理器的静态资源分支，SPA 兜底语义相同 |
| `connection` 的 `/api` 路由 | 处理器的网关分支，走同一个 `toFetchHandler` |
| `client-modules` 的 `/plugins` 路由与 index tap | 处理器的 bundle 与 index 分支，走 `graph()` / `clientPath()` |

## Why a scheme and not `file://`

客户端名册以拉取式 bundle 到达，网关经 `fetch` 触达，所以页面需要一个真实的 origin。`file://` 没有——它的 `location.origin` 是字符串 `null`，相对 fetch 会失败，两条下行流也无从发起。注册为 `standard`、`secure`、`supportFetchAPI` 的 scheme 拿到普通 origin，而 `stream` 正是让网关的 SSE 下行流不被缓冲地穿过去的那一项。

客户端半边无需任何桌面专属配置来配合：`dsh-client-connection` 从页面的 scheme 选择载体，任何非 `http(s)` 都会选中自定义 scheme 能够承载的 SSE 下行流。

## Security posture

不绑定端口、不暴露 loopback authority，因此 `/api` 浏览器信任栅栏在这个端上没有主体——唯一的调用方就是本进程打开的那个窗口。渲染进程保持 context isolation 开启、Node 集成关闭；它只通过协议处理器触达 host，别无他途。

## Run

需要已构建的产物（在仓库根目录执行 `pnpm run build`），以及环境变量或根 `.env` 中的 `DEEPSEEK_API_KEY`。

```sh
pnpm --filter @deepseek-ai/dsh-desktop run start
```

`electron` 的 postinstall 会从 GitHub 取一个约 116 MB 的平台二进制。若该链路很慢，仅为这次安装指向镜像即可——在本目录执行 `ELECTRON_MIRROR=<base-url> node node_modules/electron/install.js`——而不要配置成全仓库生效，因为它改变的是二进制的来源。

启动时不会打印任何内容：以 GUI 方式启动的 Electron 没有可达的 stdout，因此启动失败改为在对话框中上报。

## Known Limitations and Deferred Work

- **没有打包、签名与公证** — 这里只有可运行的外壳。可分发的 `.app` 还需要针对 Electron ABI 重编的 `node-pty`、一个 Developer ID 身份、Hardened Runtime entitlements 与公证；App Store 分发则完全不可达，因为 agent 会 spawn 任意进程并读取整个文件系统。
- **窗口保留系统标题栏** — `titleBarStyle: 'hiddenInset'` 更好看，但它把标题栏交给页面，而页面就是浏览器构建产物：其中没有声明任何 `-webkit-app-region: drag` 区域，于是窗口完全无法移动。可拖动条带应由客户端布局添加，而不该由这个外壳注入 CSS 去伪造。
- **没有原生菜单、窗口状态恢复与更新器** — 窗口以默认 chrome 打开，不持久化几何位置。
- **只有启动清单进得了 index.html** — index 变换由插件贡献（`client-modules` 注入启动图，`ui-theme` 注入首屏主题），但 tap 表归 webserver 所有，因此没有服务器的组合就没有可运行的链。外壳直接施加清单变换，其余贡献者被静默跳过；对 `ui-theme` 而言，这意味着首帧用默认主题而非已存偏好。让 `tapIndex` 有一个与载体无关的所有者才是正解。
- **客户端热重载关闭** — `client-hmr` 的重建流走 webserver，因此该行在外壳承载那条流之前保持禁用。
- **原生目录选择器用的是 host 那个，不是 Electron 的** — `native` 交互已被钉住，但它跑的是 host 后端的选择器而非 `dialog.showOpenDialog`。一个双face的 Electron 后端是预期的替代，且不需要改动 seam。
