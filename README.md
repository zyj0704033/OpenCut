# OpenCut

浏览器里的多轨视频剪辑器，布局和操作习惯贴近剪映专业版，每一步操作同时向 AI 开放。素材、草稿和识别都留在本机；只有使用 AI 助手时，时间线、文稿和它要查看的画面会发给你自己填写的模型服务。

![编辑器](docs/images/editor.jpg)

## 运行

需要 Node 22+ 和最新版 Chrome（用到 WebCodecs、WebGL2 和 OPFS）。

```bash
npm install
npm run dev        # http://127.0.0.1:8700
```

正式使用：`npm run build && npm run preview`。首页的「示例工程：一日」用到了大部分功能，适合先打开看看。

## 功能

- **剪辑**：多轨时间线、主轨磁吸、分割裁剪、波纹删除、复合片段、编组、标记、曲线变速、倒放、定格、关键帧
- **画面**：裁剪、6 种蒙版、色度抠图、智能抠像、17 种混合模式、调色（基础、HSL、曲线、色轮、LUT）
- **素材**：53 个滤镜、84 个特效、52 个转场、146 个动画、45 款字体、花字与文字模板、127 个贴纸、32 首配乐、69 个音效、12 个成片模板，全部原创或可商用
- **声音**：变速不变调、24 种变声、降噪、响度统一、淡入淡出、自动踩点
- **智能**：识别字幕、文稿剪辑、去静音、文本朗读、智能调色、转比例、镜头分割、音乐卡点，均在本机运行，首次使用时下载模型
- **一键成片**：口播精剪、卡点混剪、长剪短、自动包装，不需要大模型
- **AI 助手**：用一句话剪辑，知道你选中了什么、看得到当前画面，先预览再决定是否应用，一步撤销。需自备 DeepSeek 等 OpenAI 兼容接口或 Anthropic 的密钥；用 Ollama 可全程不出本机
- **导出**：MP4（H.264、HEVC、AV1）、WebM、GIF、MP3、WAV，最高 4K 60 帧；工程文件可带素材搬到另一台电脑

## 给 AI 和脚本用

界面、助手和脚本执行的是同一套命令，草稿是可读的 JSON：

- 浏览器控制台：`opencut.summary()` 查看时间线，`opencut.run([{ name: 'add_text', params: { content: '你好' } }])` 执行命令
- 命令行与 MCP 服务：见 [packages/cli](packages/cli/README.md)

## 已知限制

- 只支持桌面版 Chrome。HEIC、ProRes、AVI、FLV、TS 需先转换；杜比等浏览器不能解码的声音会被忽略并提示
- 部分模型服务不允许浏览器直接访问。用 `npm run dev` 或 `npm run preview` 打开时会自动经本机转发；放在其他静态服务器上时没有转发，办法见 [packages/cli](packages/cli/README.md)
- 没有视频防抖、运动跟踪、美颜和多蒙版
- 导出时需保持页面打开；素材存在浏览器里，清除网站数据会一并删除，重要草稿请导出工程文件

## 开发

`npm run typecheck`、`npm test`、`npm run test:e2e`（需要 Chrome，约 40 分钟）。设计见 [架构](docs/architecture.md) 和 [模块契约](docs/contracts.md)；示例画面由 `scripts/demo` 生成。
