# 隐私说明 · Privacy

[English](#english)

OpenCut 没有自己的服务器，也没有账号、统计或遥测。剪辑、预览、导出和智能工具都在你的浏览器里运行，**素材文件不会上传**。它只在下面几种情况下联网：

| 什么时候 | 发给谁 | 发送什么 |
| --- | --- | --- |
| 首次使用识别字幕、朗读、智能抠像等功能 | Hugging Face 或镜像站 hf-mirror.com，或你在设置里填的地址 | 普通的下载请求 |
| 使用 AI 助手、字幕校对或翻译 | 你自己填写的模型服务 | 你的问题、时间线摘要、文稿和字幕、助手用到的其他草稿信息；模型能看图时，还有当前画面或它要查看的画面截图 |
| 让本机的 Agent（Claude Code、Codex 等）剪辑 | 该 Agent 使用的模型服务 | 它读取的时间线、文稿和画面截图；可在「AI 助手 → 本地 Agent」里关闭。在「Agent 评测」里点开始后，选中的 Agent 会读取题目的草稿，不受这个开关影响 |
| 导入的工程文件引用了网络素材 | 该素材所在的网站 | 普通的下载请求，会先征求你同意 |

**草稿和素材**存在 Chrome 的本地存储里，清除网站数据会一并删除。

**API Key** 只存在浏览器的本地存储里，不会写进草稿或工程文件，但没有加密，请不要在公用电脑上填写。用 `npm start` 打开时，请求会经过你本机上的转发程序（只监听 127.0.0.1），再到模型服务；它不保存也不记录密钥。如果你通过 SSH 隧道使用别人机器上的 OpenCut，请求会经过那台机器。

**不想让任何内容离开电脑**：不填 API Key、不让联网的 Agent 来剪即可，或者连接本机的 Ollama。提问时附带的当前画面，可以在助手输入框旁边关闭。

**麦克风**只在你录音时使用，录音保存在本机。

发给模型服务的内容如何处理，由服务商自己的隐私政策决定。

## English

OpenCut has no server of its own, no account, no analytics and no telemetry. Editing, preview, export and smart tools run in your browser, and **your media files are never uploaded**. It uses the network only in these cases:

| When | Sent to | What |
| --- | --- | --- |
| First use of captions, text to speech, cutout and similar | Hugging Face, the mirror hf-mirror.com, or the address you set | An ordinary download request |
| Using the AI assistant, caption proofreading or translation | The model service you configured | Your request, a timeline summary, transcripts and captions, and other draft details the assistant needs; for models that accept images, also the current frame or frames it asks to see |
| Letting an agent on your computer (Claude Code, Codex, ...) edit | The model service that agent uses | The timeline, transcripts and frames it reads; can be turned off under 「AI 助手 → 本地 Agent」. Agents you start in 「Agent 评测」 read the drafts of the chosen tasks regardless of that switch |
| Opening a project file that refers to media on the web | The site hosting that media | An ordinary download request, after asking you |

**Drafts and media** live in Chrome's local storage and are deleted if you clear site data.

**API keys** are kept only in the browser's local storage, unencrypted, and never written to drafts or project files; do not enter one on a shared computer. With `npm start`, requests pass through a small proxy on your own machine (listening on 127.0.0.1 only) that neither stores nor logs keys. If you use OpenCut on someone else's machine through an SSH tunnel, requests pass through that machine.

**To keep everything on your computer**, leave the API key empty and do not let a cloud-based agent edit, or connect to a local Ollama. Attaching the current frame can be turned off next to the assistant's input box.

**The microphone** is used only while you record, and recordings stay on your computer.
