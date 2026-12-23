# @opencut/cli

用与界面相同的命令编辑 OpenCut 草稿，供脚本和外部智能体使用。草稿可以是 JSON，也可以是界面「导出工程」得到的 `.opencut` 文件（只改其中的草稿，素材原样保留），改完在界面里导入即可继续编辑。

```bash
npx opencut new demo.json --ratio 9:16
npx opencut inspect demo.json                      # 紧凑的文本时间线，适合给模型看
npx opencut search 复古 --kind filter               # 搜索资源
npx opencut tools split_clips                      # 某条命令的参数 schema
echo '[{"name":"add_text","params":{"content":"你好","atMs":0}}]' | npx opencut apply demo.json - --dry-run
npx opencut undo demo.json
```

一组命令要么全部生效，要么文件不变；出错时给出位置和改正建议。加 `--json` 得到便于程序读取的输出。

## MCP

在支持 MCP 的客户端中添加（`--root` 限定可访问的目录）：

```json
{ "mcpServers": { "opencut": { "command": "npx", "args": ["--prefix", "<仓库目录>", "opencut", "mcp", "--root", "<草稿目录>"] } } }
```

工具：`list_drafts`、`create_draft`、`get_timeline`、`get_clip`、`search_resources`、`describe_commands`、`apply_edits`、`undo`、`validate_draft` 等。

## 本地转发

有些模型服务不允许浏览器直接访问。`npx opencut proxy --target https://api.example.com` 在本机 8790 端口转发到该地址，然后在 AI 设置里把接口地址改为 `http://127.0.0.1:8790`。它只监听本机，不保存也不记录密钥。
