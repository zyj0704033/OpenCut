# @opencut/cli

用与界面相同的命令编辑 OpenCut 草稿，供脚本和外部智能体使用。草稿可以是 JSON，也可以是界面「导出工程」得到的 `.opencut` 文件（只改其中的草稿，素材原样保留），改完在界面里导入即可继续编辑。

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

## MCP

在支持 MCP 的客户端中添加（`--root` 限定可访问的目录）：

```json
{ "mcpServers": { "opencut": { "command": "npx", "args": ["--prefix", "<仓库目录>", "opencut", "mcp", "--root", "<草稿目录>"] } } }
```

工具：`list_drafts`、`create_draft`、`get_timeline`、`get_transcript`、`get_clip`、`search_resources`、`describe_commands`、`apply_edits`、`undo`、`validate_draft` 等。

一次典型的过程，以「把访谈.opencut 剪成只讲价格的部分，加个标题」为例：

| 调用 | 参数 | 得到 |
| --- | --- | --- |
| `get_transcript` | `{"file":"访谈.opencut"}` | 每句的起止时间与片段 ID |
| `search_resources` | `{"kind":"textTemplate","text":"标题"}` | 可用的标题模板 |
| `apply_edits` | `{"file":"访谈.opencut","label":"只讲价格","commands":[{"name":"delete_ranges","params":{"ranges":[{"startMs":0,"endMs":6880}]}},{"name":"add_text","params":{"templateId":"template_clean","templateSlots":["价格篇",""],"atMs":0,"durationMs":2500}}]}` | 逐条结果与变化说明；有一条出错则全部不生效，并指出错在哪、怎么改 |
| `get_timeline` | `{"file":"访谈.opencut"}` | 改完的时间线，用来核对 |

需要看画面或听声音的能力（识别字幕、智能抠像、跟踪、防抖、卡点混剪等）依赖浏览器，只在界面内的 AI 助手里提供。

## 本地转发

用 `npm run dev` 或 `npm run preview` 打开应用时，本机服务已经自带转发，常见的模型服务不需要任何设置。自建网关等其他地址用环境变量追加，多个用逗号分隔：

```bash
OPENCUT_AI_HOSTS=https://gateway.example.com npm run dev
```

把构建产物放在别的静态服务器上时没有这个转发。遇到不允许浏览器直接访问的服务，可以运行 `npx opencut proxy --target https://api.example.com`，再把 AI 设置里的接口地址改为 `http://127.0.0.1:8790`。

两种转发都只监听本机、只转到名单里的地址，不保存也不记录密钥和内容。
