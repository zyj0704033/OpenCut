<h1 align="center">OpenCut</h1>

<p align="center">
A multi-track video editor that runs in your browser, familiar to anyone who has used CapCut.<br>
No uploads, no sign-up, no watermark. And everything you can do, AI can do too.
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="PRIVACY.md#english">Privacy</a> · <a href="LICENSE">MIT License</a></p>

<p align="center"><img src="docs/images/editor.jpg" alt="The OpenCut editor" width="880"></p>

> The interface is currently in Simplified Chinese only.

## Get started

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
- **Command line and MCP server**: let agents such as Claude Code edit drafts directly. See [packages/cli](packages/cli/README.md) (in Chinese).

## Good to know

- Drafts live in Chrome's storage. **Clearing site data deletes them**, so export important projects as files.
- Smart tools download their models on first use, about 250 MB for captions.
- HEIC, ProRes, AVI, FLV and TS files are not supported. Neither are Safari, Firefox and phones.

## Credits and license

Code is under the [MIT License](LICENSE). Fonts, models and other third-party items keep their own licenses, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

An independent project, not affiliated with CapCut, 剪映 or their company, and containing none of their assets. Also not related to other projects named OpenCut on GitHub.
