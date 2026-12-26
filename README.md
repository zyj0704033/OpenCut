<p align="center"><img src="docs/images/banner-zh.jpg" alt="OpenCut：打开浏览器就能剪，AI 也能动手剪" width="880"></p>

<h1 align="center">OpenCut</h1>

<p align="center">
在浏览器里运行的多轨视频剪辑器，熟悉剪映就能直接上手。<br>
素材不上传，不用注册，导出没有水印。每一步操作也都能交给 AI 来做。
</p>

<p align="center">
<img src="https://img.shields.io/badge/Chrome-%E6%A1%8C%E9%9D%A2%E7%89%88-4285F4?logo=googlechrome&logoColor=white" alt="桌面版 Chrome">
<img src="https://img.shields.io/badge/Node-22.18%2B-5FA04E?logo=nodedotjs&logoColor=white" alt="Node 22.18+">
<img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
<a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT-blue" alt="MIT"></a>
</p>

<p align="center">
<a href="#开始使用"><b>开始使用</b></a> ·
<a href="#功能">功能</a> ·
<a href="#让-ai-来剪">让 AI 来剪</a> ·
<a href="#常见问题">常见问题</a> ·
<a href="PRIVACY.md">隐私说明</a> ·
<a href="README.en.md">English</a>
</p>

<p align="center"><img src="docs/images/demo.webp" alt="示例短片《一日》片段" width="720"></p>
<p align="center"><sub>用 OpenCut 剪辑并导出的示例短片《一日》。画面、配乐和旁白都是生成的，工程就在首页，点开能看到每一处是怎么做的。</sub></p>

## 开始使用

### 让 AI 帮你装（推荐）

把这句话发给 Claude Code、Codex、Cursor 等能在你电脑上运行命令的 AI 智能体，它会装好并在 Chrome 里打开：

```text
帮我安装并打开 https://github.com/zyj0704033/OpenCut
```

<details>
<summary><b>给 AI 智能体的安装步骤</b>（你不用看，它会自己读）</summary>

如果用户让你安装或打开 OpenCut，请在用户的电脑上完成下面的步骤。用户可能不懂编程，遇到问题请先自己排查。

1. 检查有没有 Git、Node.js（22.18 或更新）和桌面版 Chrome。缺少或版本太旧时，告诉用户要装什么，经同意再安装。
2. 把 `https://github.com/zyj0704033/OpenCut.git` 克隆到用户主目录下的 `OpenCut` 文件夹。如果已经有这个项目，就用 `git pull` 更新；如果是别的内容，换个文件夹名，不要覆盖或删除。
3. 在项目目录里运行 `npm ci --ignore-scripts` 安装依赖。
4. 在后台运行 `npm start`。它会先编译再启动，并且要在你结束任务后继续运行。如果 8700 端口被占用，先看是不是已经在运行的 OpenCut，是就直接用；不是就用环境变量 `PORT` 换一个端口，不要关掉别的程序。
5. 等网页能正常访问后，用 Chrome 打开 `http://localhost:8700`（换了端口就用新的端口），不要用其他浏览器。
6. 用简单的话告诉用户：网址是什么、下次怎么启动、怎么关闭。提醒用户草稿存在 Chrome 里，以后要用同一个网址打开，清除网站数据会删掉草稿。

</details>

### 自己动手

需要**桌面版 Chrome**（最新版）和 [Node.js](https://nodejs.org/) 22.18 或更新版本。

**1. 下载代码**

```bash
git clone https://github.com/zyj0704033/OpenCut.git
cd OpenCut
```

**2. 安装并启动**

```bash
npm ci --ignore-scripts
npm start
```

**3. 用 Chrome 打开 <http://localhost:8700>**

第一次用，建议先点首页的示例工程《一日》；旁边的「动效示例」里，柱状图、标注和标题都是用代码写的，跟着口播出现。终端窗口要保持打开；以后再用，只需要运行 `npm start`。

## 功能

<table>
<tr>
<td width="50%"><img src="docs/images/masks.jpg" alt="蒙版：多个形状叠加组合"></td>
<td width="50%"><img src="docs/images/speed.jpg" alt="曲线变速"></td>
</tr>
<tr>
<td align="center"><sub>蒙版：多个形状可以叠加组合，直接在画面上拖</sub></td>
<td align="center"><sub>曲线变速：用预设，或者自己拉曲线</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/color.jpg" alt="调色"></td>
<td width="50%"><img src="docs/images/smart-tools.jpg" alt="智能工具"></td>
</tr>
<tr>
<td align="center"><sub>调色：基础、HSL、曲线、色轮，也能导入 LUT</sub></td>
<td align="center"><sub>智能工具：字幕、配音、抠像，一键成片</sub></td>
</tr>
</table>

- **剪辑**：多轨时间线、主轨磁吸、关键帧、曲线变速、倒放、定格、复合片段、替换片段
- **画面**：6 种蒙版、绿幕抠图、智能抠像、防抖、运动跟踪、美颜美型、17 种混合模式
- **声音**：录音、变速不变调、24 种变声、降噪、响度统一、自动踩点
- **素材**：53 个滤镜、84 个特效、52 个转场、146 个动画、45 款字体、46 个文字模板、127 个贴纸、32 首配乐、69 个音效、12 个成片模板
- **智能工具**：识别字幕、按文稿剪辑、去静音、文本朗读、智能调色、横竖屏互转、镜头分割，都在你的电脑上运行，不需要密钥
- **一键成片**：口播精剪、卡点混剪、长剪短、自动包装
- **导出**：MP4、WebM、GIF，或只导出声音；最高 4K 60 帧

## 让 AI 来剪

界面上的每个操作背后都是一条命令，AI 用的是同一套，所以你能做的它基本也能做。

**在编辑器里**：点右上角「AI 助手」，填入自己的 API Key，然后直接说想要的效果，例如“把所有字幕改成黄色，字号大一点”。它会先给出可预览的方案，你确认后才应用，一步就能撤销。支持 DeepSeek、Claude、OpenAI、通义千问、Kimi、本机 Ollama，以及其他兼容接口。费用由服务商收取，效果取决于你选的模型。

**用你自己的 Agent（Claude Code、Codex 等）**：不需要 API Key。保持 OpenCut 页面打开，点「AI 助手 → 本地 Agent」，复制那句话发给你的 Agent，再说想要的效果。它的修改会立刻出现在网页的时间线上，你手动改的它也能读到，每一步都能撤销。它还能看画面、导入素材、识别字幕、导出成片。

经常用的话，可以装成 MCP 工具，以后直接说“用 OpenCut 剪……”就行（把路径换成你的，页面里有现成的命令可以复制）：

```bash
claude mcp add --scope user opencut -- node "<OpenCut 目录>/packages/cli/src/main.ts" mcp   # Claude Code
codex mcp add opencut -- node "<OpenCut 目录>/packages/cli/src/main.ts" mcp                 # Codex
```

### 让 Agent 写代码做动效

内置素材做不出来的画面，可以让你的 Agent 为这一条视频现写：会数给你看涨了几倍的柱状图、跟着东西走的标注、说到哪个字就出现哪个字的标题。

<img src="docs/images/graphics.jpg" width="100%" alt="动效示例里的四段动效：片头标题、跟随标注、柱状图、逐字关键词">

- **先看看效果**：首页的「动效示例」不用装任何东西，打开就能播放和导出。
- **怎么用**：接好 Agent 后，直接说“讲到销量那句，加一个柱状图”。它会读口播里每个字的时间、看画面里哪里有空位，写好后放上时间线。
- **之后还能改**：选中动效，在右侧改文字、数据、颜色和出现的时刻，画面会自动更新；想换样子，就再跟 Agent 说。前面的口播剪短了，点一下「重新对齐」就能对上。

制作和修改动效要用到第三方软件 [Remotion](https://www.remotion.dev)，需要你自己装一次（约 230 MB），Agent 会给出命令并先问你。个人和 3 人以内的公司可以免费用，更大的公司需要购买授权，请以它的[授权说明](https://www.remotion.dev/docs/license)为准。

**比比谁剪得好**：换了 Agent、换了模型，或者 OpenCut 更新之后，是不是真的更好？点首页右上角的「Agent 评测」，或「AI 助手 → 评测」：

1. 选题目。有 12 道现成的，也可以把你正在剪的草稿存成题目。
2. 选两位以上的选手，例如 Claude Code 和 Codex、两种模型，或 OpenCut 的新旧两个版本。以前跑过的题，只选新版本就行，会自动和旧成绩并排。
3. 点「开始对比」。它们各剪一份副本，你的草稿不会被改动。剪完并排播放，先投票再揭晓谁是谁。

用时、费用和对错都记在成绩单里，以后改版再跑同样的题，就能看出哪里变好、哪里退步。运行的是你电脑上的 Claude Code 或 Codex，会消耗你自己的额度，开始前会写明要跑几次。

**不打开网页**：命令行也能直接编辑草稿文件，适合写脚本批量处理。改完把 `tips.json` 拖进首页就能播放、修改和导出：

```bash
npx opencut new tips.json --ratio 9:16
npx opencut apply tips.json packages/cli/examples/text-short.json   # 只用内置资源做一条竖屏短视频
npx opencut inspect tips.json                                        # 给模型看的文本时间线
```

更多用法见 [packages/cli](packages/cli/README.md)。

## 隐私

没有账号，没有统计，素材和草稿只存在你的浏览器里。只有使用 AI 助手（包括字幕校对和翻译）时，时间线摘要、文稿和当前画面等内容才会发给**你自己填写**的模型服务。完整说明见 [PRIVACY.md](PRIVACY.md)。

## 常见问题

<details>
<summary><b>草稿存在哪里？会丢吗？</b></summary>

存在 Chrome 的本地存储里。**清除网站数据会一起删掉**，换浏览器、换电脑或换端口也看不到。重要的草稿请在首页的草稿菜单里选「导出工程文件」，素材会一起打包。
</details>

<details>
<summary><b>识别字幕、朗读或抠像一直在下载</b></summary>

这些功能第一次使用时要下载模型，识别字幕约 250 MB，下载后会缓存。会自动在 huggingface.co 和 hf-mirror.com 之间选择，也可以在 AI 设置里换成别的地址。
</details>

<details>
<summary><b>有的素材导入不了，或者没有声音</b></summary>

暂不支持 HEIC、ProRes、AVI、FLV 和 TS，请先转成 MP4。杜比等浏览器不能解码的声音会被忽略并提示。
</details>

<details>
<summary><b>播放卡顿</b></summary>

预览和导出都用你电脑的显卡。先在 <code>chrome://gpu</code> 确认 WebGL 是 “Hardware accelerated”，再在播放器右上角的菜单里打开「流畅优先」，它会降低预览清晰度，不影响导出。
</details>

<details>
<summary><b>提示端口 8700 被占用</b></summary>

换一个端口启动：`PORT=8800 npm start`（macOS / Linux），然后打开 <http://localhost:8800>。草稿按网址分开保存，之后请固定用同一个端口。
</details>

<details>
<summary><b>支持 Safari、Firefox 或手机吗？</b></summary>

目前只支持桌面版 Chrome。
</details>

<details>
<summary><b>还缺什么？</b></summary>

还没有画笔抠像、智能补帧和自定义快捷键。同一份草稿一次只能在一个窗口里编辑。
</details>

## 工作原理

```mermaid
flowchart LR
    A["界面操作"] --> D["命令层<br>校验 · 撤销"]
    B["AI 助手"] --> D
    C["命令行 / MCP"] --> D
    D --> E["草稿 JSON"]
    E --> F["WebGL2 渲染"]
    F --> G["实时预览"]
    F --> H["WebCodecs 导出"]
```

预览和导出共用同一套渲染，看到的就是导出的。设计说明见[架构](docs/architecture.md)。

## 参与开发

```bash
npm ci             # 含测试用的 ffmpeg
npm run dev        # 开发服务器，改完即时生效
npm run typecheck
npm test           # 单元测试
npm run test:e2e   # 在真实 Chrome 里跑，约 40 分钟
```

| 目录 | 内容 |
| --- | --- |
| `packages/core` | 草稿协议、命令、资源目录，不依赖浏览器 |
| `packages/cli` | 命令行与 MCP 服务 |
| `apps/web/src/engine` | 渲染、媒体解码、混音、导出、画面分析 |
| `apps/web/src/timeline`、`workspace` | 时间线、播放器、属性面板、首页 |
| `apps/web/src/content` | 文字、贴纸、配乐和模板 |
| `apps/web/src/ai` | AI 助手与智能工具 |
| `apps/web/src/arena` | Agent 对比评测 |

各模块的接口约定见[模块契约](docs/contracts.md)。这是业余时间维护的项目，欢迎提 issue 和 PR，但不保证每个需求都会做。反馈问题时请附上 Chrome 版本、操作步骤，以及控制台（<kbd>⌥⌘J</kbd> / <kbd>Ctrl+Shift+J</kbd>）里的红色报错。

## 致谢与声明

[Transformers.js](https://github.com/huggingface/transformers.js) · [ONNX Runtime](https://github.com/microsoft/onnxruntime) · [Whisper](https://github.com/openai/whisper) · [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh) · [MediaPipe](https://github.com/google-ai-edge/mediapipe) · [RNNoise](https://github.com/xiph/rnnoise) · [React](https://react.dev/) · [Lucide](https://lucide.dev/)

交互习惯参考了剪映专业版。本项目独立开发，与剪映、CapCut 及其公司没有关联，也不包含它们的素材；与 GitHub 上其他名为 OpenCut 的项目也没有关联。

## 许可证

代码使用 [MIT 许可证](LICENSE)。字体、模型等第三方内容各有自己的许可，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
