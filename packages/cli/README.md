# @opencut/cli

用与界面相同的命令编辑 OpenCut 草稿，供脚本和外部智能体使用。有两种用法：直接操作网页里打开着的草稿，或编辑草稿文件。

## 操作打开着的网页

`npm start` 启动的本机服务同时连着网页和智能体，修改由网页执行，因此两边始终是同一份草稿。用法见 [AGENTS.md](../../AGENTS.md)，也可以运行 `npx opencut live` 查看。

- 每次提交是一步可撤销的历史，标记为 AI 所做。智能体只能撤销自己的修改。
- 用户在智能体查看之后又改过时间线时，提交会被拦下一次，并告诉它变了什么。
- 超过约 40 秒的操作返回 `taskId`，用 `wait_task` 继续等。
- 智能体始终只操作一份草稿：MCP 在第一次操作后锁定，命令行用 `--draft` 写明。用户切换草稿或开着别的窗口都不影响；这份草稿没有打开时返回错误，不会改到别的上面。
- 同时运行多个服务时用 `--port` 指定连接哪一个。
- 用户可以在「AI 助手 → 本地 Agent」里随时暂停。
- 服务只监听本机。地址和口令写在 `~/.opencut/`（可用环境变量 `OPENCUT_HOME` 更改），只有当前系统用户能读；其他网站的请求会被拒绝。

## 编辑草稿文件

草稿可以是 JSON，也可以是界面「导出工程」得到的 `.opencut` 文件（只改其中的草稿，素材原样保留），改完在界面里导入即可继续编辑。

```bash
npx opencut new demo.json --ratio 9:16
npx opencut inspect demo.json                      # 紧凑的文本时间线，适合给模型看
npx opencut search 复古 --kind filter               # 搜索资源
npx opencut tools split_clips                      # 某条命令的参数 schema
echo '[{"name":"add_text","params":{"content":"你好","atMs":0}}]' | npx opencut apply demo.json - --dry-run
npx opencut query demo.json get_transcript         # 时间线上依次说了什么，时间可直接用于剪辑
npx opencut undo demo.json
```

一组命令要么全部生效，要么文件不变；出错时给出位置和改正建议。加 `--json` 得到便于程序读取的输出。

## 示例

**从零生成一条竖屏短视频**：一个 JSON 文件就是一组命令，后面的命令用 `$6.clipId` 引用前面第 7 条命令新建的片段。只用内置资源，不需要任何素材。

```bash
npx opencut new tips.json --ratio 9:16
npx opencut apply tips.json packages/cli/examples/text-short.json
```

在界面首页导入 `tips.json` 即可播放、修改和导出。

**按说了什么来剪**：[examples/cut-by-transcript.mjs](examples/cut-by-transcript.mjs) 只留下提到关键词的句子并配上字幕。先在界面里识别字幕，再「导出工程」：

```bash
node packages/cli/examples/cut-by-transcript.mjs 访谈.opencut 价格 优惠
# 留下 2 句，20.0 秒 → 5.5 秒
```

## 用脚本修改

批量或需要计算的修改，写一段 TypeScript 比 JSON 命令更短也更准：

```bash
npx opencut run demo.json 脚本.ts --label 标重点     # 草稿文件
npx opencut live run 脚本.ts --draft draft_xxx      # 网页里打开着的草稿
npx opencut api splitClips                          # 函数的参数和返回值
```

- 全局有 `d`（草稿）和 `args`（`--args` 传入的参数）。剪辑函数由命令定义生成，与 JSON 命令一一对应，名称改为驼峰写法。
- 脚本在草稿副本上运行，成功后一次提交，对应一步撤销。期间用户改过草稿，就用最新内容重跑。
- 脚本在单独的受限进程里运行：没有网络、模块和环境变量，不能写文件或启动程序，超过 30 秒会被停止。这用来防止误操作，不能当作运行恶意代码的安全边界。
- 需要编辑器提示类型时，在脚本开头写 `declare const d: import('<仓库目录>/packages/cli/src/script/api.ts').ScriptDraft;`。

MCP 默认提供 `run_script` 与 `script_api`；加 `--edit tools` 换回 JSON 命令方式，`--edit both` 两者都给。

## 动效：用 Remotion 写代码做画面

智能体可以用 [Remotion](https://www.remotion.dev) 为一条视频现写动效，渲染成透明片段放上时间线；源码和参数一起存进草稿，之后能在面板里改，也能取回源码继续写。设计见 [0003](../../docs/decisions/0003-graphics-as-code.md)。

OpenCut 不包含 Remotion，需要时由用户安装一次（约 230MB，macOS、Linux、Windows 通用）：

```bash
npm install --prefix ~/.opencut/graphics --ignore-scripts remotion@4 @remotion/bundler@4 @remotion/renderer@4 react@19 react-dom@19
```

**授权**：Remotion 不是 MIT 之类的开源许可。官方说明中，个人、3 人及以下的公司和多数非营利组织可以免费使用（含商用），其他公司需要购买许可，通过程序渲染的用法另有计价方式。是否适用请自行确认：[授权与价格](https://www.remotion.dev/docs/license)、[常见问题](https://www.remotion.dev/docs/license/faq)、[LICENSE.md](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md)。有许可证密钥时，启动 OpenCut 前设置环境变量 `REMOTION_LICENSE_KEY`，渲染会按 Remotion 的方式上报用量；不设置则不上报。

| 操作 | 用途 |
| --- | --- |
| `graphic_status` | 能否渲染、工作区位置、已有项目；没装时给出安装命令 |
| `graphic_guide` | 准则、`@opencut/kit` 用法、范例源码 |
| `graphic_context` | 某段时间的逐词时间、节拍、人脸与文字的位置、跟踪轨迹、配色和带标尺的截图 |
| `render_graphic` | 渲染工作区里的项目，或用 `files` 直接传源码。`preview` 只出静图并叠在成片上；`atMs` 新放一段，`clipId` 原位替换 |
| `open_graphic` | 把草稿里某段动效的源码写回工作区 |

工作区在 `~/.opencut/graphics/`（可用环境变量 `OPENCUT_GRAPHICS` 更改）：

```
projects/<名字>/index.tsx      默认导出 React 组件，直接接收 props；背景留空即透明
projects/<名字>/graphic.json   durationMs、props、params；width、height、fps 缺省与画布相同
kit/                           @opencut/kit 的副本，供查阅，会随版本更新，改它没有作用
```

- 渲染在单独的进程里进行，使用本机已有的 Chrome（可用 `CHROME_PATH` 指定），没有时 Remotion 会下载一个。打包结果和浏览器会沿用一会儿，连续修改时更快。`OPENCUT_GRAPHIC_CONCURRENCY` 可调整同时绘制的帧数。
- 自带字体用 `staticFile('fonts/…')` 引用，或用 kit 的 `font()`。只能引用自己文件夹里的文件、kit 和工作区里装好的包。
- 打开、播放和导出从不运行动效代码。代码只在这台电脑上写过或经用户同意后才能渲染，按内容指纹记在 `trusted.txt`；来自别处的代码，请先读过再同意，它运行时能访问网络。

## MCP

```bash
claude mcp add --scope user opencut -- node "<仓库目录>/packages/cli/src/main.ts" mcp
codex mcp add opencut -- node "<仓库目录>/packages/cli/src/main.ts" mcp
```

其他客户端：

```json
{ "mcpServers": { "opencut": { "command": "node", "args": ["<仓库目录>/packages/cli/src/main.ts", "mcp", "--root", "<草稿目录>"] } } }
```

`--draft <编号>` 从一开始就只操作网页里的这份草稿。

`--root` 限定可访问的草稿文件目录，缺省为启动时所在的目录；导入素材和导出成片的路径不受它限制，但只接受媒体文件，导出不会覆盖已有文件。

工具：`get_editor_state`、`get_timeline`、`get_transcript`、`get_clip`、`search_resources`、`describe_commands`、`apply_edits`、`undo`、`view_frames`、`list_smart_tools`、`run_smart_tool`、`wait_task`、`import_media`、`export_video`、`render_graphic` 等。前面几个读写草稿的工具不给 `file` 时操作网页，给出时操作文件。

编辑草稿文件的典型过程，以「把访谈.opencut 剪成只讲价格的部分，加个标题」为例：

| 调用 | 参数 | 得到 |
| --- | --- | --- |
| `get_transcript` | `{"file":"访谈.opencut"}` | 每句的起止时间与片段 ID |
| `search_resources` | `{"kind":"textTemplate","text":"标题"}` | 可用的标题模板 |
| `apply_edits` | `{"file":"访谈.opencut","label":"只讲价格","commands":[{"name":"delete_ranges","params":{"ranges":[{"startMs":0,"endMs":6880}]}},{"name":"add_text","params":{"templateId":"template_clean","templateSlots":["价格篇",""],"atMs":0,"durationMs":2500}}]}` | 逐条结果与变化说明；有一条出错则全部不生效，并指出错在哪、怎么改 |
| `get_timeline` | `{"file":"访谈.opencut"}` | 改完的时间线，用来核对 |

需要看画面或听声音的能力（识别字幕、智能抠像、跟踪、防抖、卡点混剪等）依赖浏览器，只能对网页里打开着的草稿使用。

## 对比评测

网页的「Agent 评测」经由 `src/arena/` 里的服务工作，它附在 `npm start` 和 `npm run dev` 的服务器上，接口约定见 [protocol.ts](src/arena/protocol.ts)：

- 列出可以比较的 OpenCut 版本：每个能操作网页的提交都算一个，包括标签和分支。评测旧版本时，把那个提交的 `packages/` 取出到 `.opencut/versions/`，只保留最近用过的几个，不影响当前代码。测当前代码时，也先把此刻的 `packages/` 存成固定的一份，跑的途中可以继续改。
- 在空的临时目录里启动 `claude` 或 `codex`，只给它 OpenCut 的工具，读取过程、用时、token 和费用。页面关闭或点停止时，它也随之结束。
- 选手始终只能操作自己那份草稿；`opencut mcp --draft <编号>` 启动后也不能换草稿。
- 只接受本机、同源的页面。

内置题里能自动核对的几道也可以在命令行批量跑（会消耗模型额度）：`node tests/bench/run.mjs <应用地址> <结果.jsonl>`。

## 本地转发

用 `npm run dev` 或 `npm run preview` 打开应用时，本机服务已经自带转发，常见的模型服务不需要任何设置。自建网关等其他地址用环境变量追加，多个用逗号分隔：

```bash
OPENCUT_AI_HOSTS=https://gateway.example.com npm run dev
```

把构建产物放在别的静态服务器上时没有这个转发。遇到不允许浏览器直接访问的服务，可以运行 `npx opencut proxy --target https://api.example.com`，再把 AI 设置里的接口地址改为 `http://127.0.0.1:8790`。

两种转发都只监听本机、只转到名单里的地址，不保存也不记录密钥和内容。
