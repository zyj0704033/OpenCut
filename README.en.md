<h1 align="center">OpenCut</h1>

<p align="center">
A multi-track video editor that runs in your browser, familiar to anyone who has used CapCut.<br>
No uploads, no sign-up, no watermark. And everything you can do, AI can do too.
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="PRIVACY.md#english">Privacy</a> · <a href="LICENSE">MIT License</a></p>

<p align="center"><img src="docs/images/editor.jpg" alt="The OpenCut editor" width="880"></p>

> The interface is currently in Simplified Chinese only.

## Get started

### Let your AI agent do it (recommended)

Send this to Claude Code, Codex, Cursor or any agent that can run commands on your computer. It installs OpenCut and opens it in Chrome:

```text
Install and open https://github.com/zyj0704033/OpenCut for me
```

<details>
<summary><b>Installation steps for AI agents</b> (your agent reads these, you don't need to)</summary>

If the user asks you to install or open OpenCut, carry out these steps on their computer. They may not know how to code, so try to solve problems yourself first.

1. Check for Git, Node.js (22.18 or newer) and desktop Chrome. If something is missing or too old, tell the user what is needed and install it only after they agree.
2. Clone `https://github.com/zyj0704033/OpenCut.git` into a folder named `OpenCut` in the user's home directory. If this project is already there, update it with `git pull`. If the folder holds something else, use another name; do not overwrite or delete it.
3. In the project folder, run `npm ci --ignore-scripts` to install dependencies.
4. Run `npm start` in the background. It builds first, then serves the app, and it must keep running after you finish. If port 8700 is in use, check whether OpenCut is already running there and use it if so. Otherwise pick another port with the `PORT` environment variable; do not stop other programs.
5. Once the page responds, open `http://localhost:8700` in Chrome (or the port you chose), not in another browser.
6. Tell the user in plain words the address, how to start it next time and how to stop it. Remind them that drafts are stored in Chrome, so they should keep using the same address, and that clearing site data deletes them.

</details>

### Do it yourself

You need the latest **desktop Chrome** and [Node.js](https://nodejs.org/) 22.18 or newer.

```bash
git clone https://github.com/zyj0704033/OpenCut.git
cd OpenCut
npm ci --ignore-scripts
npm start
```

Open <http://localhost:8700> in Chrome and try the demo project 《一日》 on the home screen. Its footage, music and narration are all generated.

<p align="center"><img src="docs/images/demo.webp" alt="Excerpt from the demo film" width="720"></p>

## Features

- **Editing**: multi-track timeline, magnetic main track, keyframes, speed curves, reverse, freeze frames, compound clips
- **Picture**: 6 mask shapes, chroma key, AI cutout, stabilization, motion tracking, face retouch, 17 blend modes, HSL, curves, wheels and LUTs
- **Sound**: recording, pitch-preserving speed, 24 voice effects, noise reduction, loudness, beat detection
- **Library**: 53 filters, 84 effects, 52 transitions, 146 animations, 45 fonts, 46 text templates, 127 stickers, 32 music tracks, 69 sound effects, 12 project templates
- **Smart tools, on your device**: captions (Chinese and English), transcript editing, silence removal, text to speech, auto color, auto reframe, scene detection, one-click edits
- **Export**: MP4, WebM, GIF or audio only, up to 4K at 60 fps

## Built for AI

The interface, the built-in assistant and external agents all use the same commands on a readable JSON draft.

- **Assistant**: add your own API key (DeepSeek, Claude, OpenAI, Qwen, Kimi, local Ollama or any compatible endpoint) and describe the edit. It shows a plan you can preview; one step undoes it. Results depend on the model.
- **Your own agent (Claude Code, Codex, ...)**: no API key needed. Keep the OpenCut page open, go to 「AI 助手 → 本地 Agent」 (AI assistant → Local agent), copy the prompt there and send it to your agent. Its edits appear in the open timeline right away, it sees the edits you make by hand, and every step can be undone. It can also look at frames, import media, add captions and export. The same page has one-line commands to install the MCP server.
- **Compare agents**: 「Agent 评测」 on the home page gives two agents, two models or two OpenCut versions the same draft and the same request, plays the results side by side, lets you vote before revealing who made which, and keeps a scoreboard. It runs the Claude Code or Codex on your computer and uses your own quota.
- **Draft files**: the command line can also edit draft files without a browser. See [packages/cli](packages/cli/README.md) (in Chinese).

## Good to know

- Drafts live in Chrome's storage. **Clearing site data deletes them**, so export important projects as files.
- Smart tools download their models on first use, about 250 MB for captions.
- HEIC, ProRes, AVI, FLV and TS files are not supported. Neither are Safari, Firefox and phones.

## Credits and license

Code is under the [MIT License](LICENSE). Fonts, models and other third-party items keep their own licenses, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

An independent project, not affiliated with CapCut, 剪映 or their company, and containing none of their assets. Also not related to other projects named OpenCut on GitHub.
