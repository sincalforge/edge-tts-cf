# Edge TTS Clone - Cloudflare Pages 部署包

基于 Cloudflare Pages 与 Pages Functions 的 Microsoft Edge 文字转语音工具，支持 74 种语言、约 318 种声音，自动生成 MP3 + VTT/SRT 字幕。语音请求通过同源 Function 转发，以兼容 Microsoft Edge Read Aloud 服务的 WebSocket 鉴权要求。

## 功能

- 74 种语言 / 318+ 声音
- 语速调节（0.5x ~ 3x）
- 自动生成 VTT / SRT 字幕
- 声音试听
- 深色模式
- 无需用户自备 API Key；通过 Cloudflare Pages Function 合成语音

## 技术说明

- 浏览器端调用同源 `/api/tts` Pages Function；Function 再连接微软 Edge Read Aloud WebSocket 服务（`speech.platform.bing.com`）
- 需要 Cloudflare Pages Functions，因此不再兼容 GitHub Pages 或纯静态托管
- Function 使用可配置的 Chromium 协议版本，并由浏览器获取 MP3 与字幕数据

## 部署到 Cloudflare Pages

### 方式一：Git 连接（推荐）

1. 将完整仓库（**包括根目录的 `functions/` 文件夹**）推送到 GitHub 或 GitLab。
2. 在 [Cloudflare Dashboard](https://dash.cloudflare.com/) 中选择 **Workers & Pages** → **Create** → **Pages** → **Connect to Git**，然后选择该仓库。
3. 使用以下构建设置：

   | 配置项 | 值 |
   | --- | --- |
   | Framework preset | None |
   | Build command | 留空 |
   | Build output directory | `.` |

4. 保存并部署。`functions/api/tts.js` 会自动成为同源的 `POST /api/tts` 接口。

### 方式二：Wrangler CLI

```bash
# 在 edge-tts-cf 根目录执行
npx wrangler pages deploy . --project-name=edge-tts-clone
```

> **不要使用 Cloudflare 仪表盘的拖拽上传。** 该方式不会编译根目录的 `functions/` 文件夹，因此页面会显示“Pages Functions 是否已部署”一类的错误。若必须使用直接上传，请改用上面的 Wrangler 命令。

### 环境变量

默认协议版本为 `143.0.3650.75`，Function 使用 v2 版 `Sec-MS-GEC` 令牌（`Sec-MS-GEC-Version=2-<版本号>`，算法移植自 rany2/edge-tts 7.3.x）。如上游协议版本变更，可在 Pages 项目的 **Settings → Environment variables** 中设置 `EDGE_TTS_CHROMIUM_VERSION`，然后重新部署，例如设置为 `143.0.3650.75`。

## 本地预览

```bash
# 通过 Wrangler 启动，才能同时运行 Pages Function
npx wrangler pages dev .
```

打开终端显示的本地地址即可使用。

## 目录结构

```
edge-tts-cf/
├── index.html          # 主页面
├── js/
│   ├── edge-tts.js     # 同源 API 客户端 + 字幕生成
│   ├── voices.js       # 74 语言 / 318 声音数据
│   └── app.js          # 界面逻辑
├── functions/
│   └── api/tts.js      # Edge Read Aloud WebSocket 代理
├── _headers            # Cloudflare 安全头
└── README.md
```

## 注意事项

1. **网络**：浏览器需要访问您的 Pages 域名；由 Cloudflare Function 访问 `speech.platform.bing.com`。
2. **部署方式**：必须以 Git 集成或 Wrangler 部署，以便编译 Pages Functions；拖拽上传仅会部署静态文件。
3. **合规**：本项目仅供学习交流，请遵守 [Microsoft 服务条款](https://www.microsoft.com/servicesagreement)。商业使用请自行评估风险。
4. **上游兼容性**：该服务不是稳定公开 API。微软可能变更协议；届时优先更新 `EDGE_TTS_CHROMIUM_VERSION`，必要时同步维护 `functions/api/tts.js`。

## 参考

- 原站：https://edge-tts.com
- Python 版：https://github.com/rany2/edge-tts
- 微软 Edge Read Aloud 服务
