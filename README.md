# OpenCut

浏览器里的多轨视频剪辑器，界面和习惯贴近剪映专业版，所有操作同时向 AI 开放。素材和草稿只保存在本机浏览器中，不上传。

## 运行

需要 Node 22+ 和最新版 Chrome。

```bash
npm install
npm run dev        # http://127.0.0.1:8700
```

正式构建：`npm run build && npm run preview`。检查：`npm run typecheck`、`npm test`、`npm run test:e2e`。

## 文档

- [架构](docs/architecture.md)：设计原则与草稿协议
- [契约](docs/contracts.md)：模块分工、接口与测试方法

控制台里的 `window.opencut` 可以直接驱动编辑器，例如 `opencut.summary()` 查看时间线，`opencut.run([{ name: 'add_text', params: { content: '你好' } }])` 执行命令。
