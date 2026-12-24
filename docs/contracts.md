# 模块契约

先读 [architecture.md](architecture.md)。本文规定六个区域各自拥有哪些文件、通过哪些接口相连。接口的准确签名以 TypeScript 文件为准，这里只说明分工、语义和约定。

## 1. 文件归属

多人并行开发时只改自己拥有的文件；需要别处改动时，写明「哪个文件、要什么、为什么」，由整合者处理。

| 区域 | 拥有 | 对外导出 |
|---|---|---|
| 基础 | `packages/core/**`（下列例外）、`apps/web/src/{app,contracts,store,storage,ui,styles}/**`、`tests/support/**`、`tests/*.ts`、`scripts/**`、所有配置与 `package.json` | 见 §3–§5 |
| A 渲染 | `apps/web/src/engine/render/**`、`packages/core/src/catalog/builtin/render/**` | `createRenderEngine()` |
| B 媒体 | `apps/web/src/engine/media/**`、`packages/core/src/catalog/builtin/audio.ts` | `createMediaEngine(deps)` |
| C 时间线 | `apps/web/src/timeline/**` | `register(app)` |
| D 工作区 | `apps/web/src/workspace/**` | `register(app)` |
| E 内容库 | `apps/web/src/content/**`、`packages/core/src/catalog/builtin/content/**`、`apps/web/public/content/**` | `register(app)`、`createContentRenderer(deps)`、`resolveResource(id)`、成片模板与示例工程 |
| F 智能 | `apps/web/src/ai/**`、`apps/web/public/ai/**`、`packages/cli/**`（命令行与 MCP 服务） | `register(app)`、`createMatteProvider()` |

每个区域的测试放在 `apps/web/test/<区域>/*.test.ts`（单元）和 `tests/e2e/<区域>/*.spec.ts`（浏览器），区域名为 `render media timeline workspace content ai`。

导出的函数名、参数和文件路径（各区 `index.ts`）不可改名，`app/bootstrap.ts` 依赖它们。区内其他文件可随意重组。

**依赖**：装新包前确认许可宽松（MIT / BSD / Apache-2.0 / ISC / OFL；不用 GPL / LGPL / MPL），并加锁，避免同时改 `package.json`：
`flock /tmp/claude-1100/opencut-npm.lock npm install -w apps/web <包名>`

## 2. 总体连接

```
timeline(C) workspace(D) content 面板(E) ai(F)
      │  dispatch / preview / insertItems          ← 唯一的修改途径
      ▼
  store/editor ──► core.DraftEditor（校验、原子执行、撤销）──► 草稿
      │ 订阅                                           │ 自动保存
      ▼                                                ▼
 media.player(B) ──► Renderer(A) ◄── ContentRenderer(E)   storage
 media.exporter(B) ─┘    ▲   ▲
            FrameSource(B)   MatteProvider(F)
```

预览、导出、封面、AI 看图都调用同一个 `Renderer`；声音都走 `renderAudio` / 播放共用的同一套处理。

## 3. core：`@opencut/core`

纯函数与命令，无浏览器依赖。常用入口：

| 用途 | 导出 |
|---|---|
| 帧网格 | `alignToFrame` `frameToMs` `msToFrame` `formatTimecode` |
| 变速映射 | `clipToSourceTime` `sourceToClipTime` `clipRateAt` `averageRate` |
| 某时刻取值 | `evaluateProperty` `evaluateClip` `evaluateGain` `activeAnimations` |
| 某时刻画面 | `buildScene(draft, sequenceId, timeMs)` → 从下到上的图层，关键帧、变速、定格、倒放、转场余量、复合片段都已换算 |
| 声音与解码计划 | `collectAudio` `collectVideo`，复合片段已展开 |
| 几何 | `clipBox(clip, canvas, contentSize)`：渲染与画布手柄**必须**共用；`hitBox` `boxCorners` |
| 吸附 | `collectSnapPoints` `snapRange` `nearestSnap`（时间）；`snapBox` `snapRotation`（画布） |
| 裁剪范围 | `trimBounds(draft, clip)` |
| 属性表 | `listProperties(clip, catalog)` `getPropertyMeta` `readProperty`：名称、范围、步长、显示单位、能否打关键帧 |
| 资源 | `catalog.search/get/getOf/list`、`resolveParams` |
| AI | `getToolDefinitions` `getBatchTool` `runQuery` `summarizeDraft` |

**数值约定**：时间为整数毫秒；`transform.x/y` 画布边缘 ±0.5；比例、强度、不透明度 0..1；调色项 -100..100；音量为线性增益（1 原声，10 = +20dB）；字号为画布短边百分比，文字的其他长度以字号倍数计；角度顺时针。

**关键帧**：`clip.keyframes[属性路径]`，`timeMs` 相对片段开头，允许落在片段外（裁剪不丢数据，显示时忽略）。属性已有关键帧时，`set_properties` 传 `atMs` 会在该时刻打帧。

**轨道**：数组从下到上为 音频轨 → 主轨 → 其余画面轨；时间线界面按倒序显示。同轨不重叠，主轨磁吸只作用于主时间线。

**转场**挂在前一个片段的 `transition` 上，以剪切点为中心，不改变总时长。主轨转场时，每个片段的画布背景随片段一起移动。

**内置配乐与音效**：`add_clip` 的 `assetId` 可直接写 `music_…` / `sfx_…`，核心自动登记素材并带上时长与节拍。

**拖动预览**：`preview()` 用 `quick` 试运行，跳过逐片段的完整校验；提交时仍会校验。同一批命令里被搬空的轨道自动清除，只有显式 `add_track` 的空轨道会保留。

### 新增资源

1. 在自己拥有的 `catalog/builtin/…` 中登记元数据：`id`（`<类型>_<名字>`，发布后不改）、中文名、一句话描述效果、标签、分类、`params`。
2. 在引擎中按同一 ID 登记实现。目录里有的，引擎必须都能渲染；每区各写一条测试保证两边 ID 一致。

描述和标签是 AI 选资源的唯一依据，要写清视觉或听觉效果，以及适合的场景。

## 4. 状态与修改：`@/store`

```ts
// 一次提交
const r = dispatch('split_clips', { clipIds: [id], atMs });      // 类型安全；失败自动弹提示
if (r.ok) selectClips([r.result.splits[0].rightId]);
dispatchAll([call('add_clip', {…}), { name: 'set_filter', params: { clipIds: ['$0.clipId'], … } }], { label: '套用风格' });

// 拖动：每次从已提交状态重算，松手只产生一步历史
onMove: preview([call('trim_clip', { clipId, endMs })]);
onUp:   commitPreview();        // 或 cancelPreview()
```

- 组件读 `useEditor(s => s.draft)`：预览期间它就是临时结果，播放器和时间线会自动跟着变。拖动起点用 `committed`。
- 滑杆用 `onPreview` + `onCommit`；连续输入（文本框、方向键）用 `dispatch(…, { mergeKey })` 合并历史。
- 选择：`selectClips`（自动带上编组）、`selectTransition`、`selectKeyframes`、`useSelectedClips`。
- 复合片段：`enterCompound(compoundId)` / `leaveCompound()`；当前时间线用 `currentSequence()`。新建片段类命令要传 `sequenceId`。
- `playbackStore.timeMs` 播放时每帧变化。画播放头用 `playbackStore.subscribe` 直接改样式，不要让大组件订阅它。写入只由 `PlaybackController` 进行，其他代码调用 `services().media.player.seek()`。
- `uiStore` 存界面偏好（面板、缩放、收藏），不进草稿。

## 5. 应用层：`@/app`

| 模块 | 用途 |
|---|---|
| `services()` | 取 `render media content mattes files projects`；不要在模块顶层调用 |
| `registry` / `ActionDef` | 登记区域、面板、属性页、动作。快捷键、右键菜单、工具栏、快捷键列表都由动作生成 |
| `insertItems(items, target)` | 把素材或资源加到时间线，所有面板的「+」、双击、拖放共用；`insertCalls` 只生成命令，供拖放预览 |
| `beginDrag` / `dragStore` | 面板拖出内容；落点读 `dragStore.getState().items`（`dragover` 阶段读不到 dataTransfer） |
| `importFiles` / `importStore` | 导入本地文件与进度 |
| `captureFrame(s)` / `captureCover` | 渲染任意时刻为图片 |
| `createProject` `openProject` `closeProject` `saveNow` | 草稿生命周期；自动保存、关闭前保存已处理 |
| `window.opencut` | 自动化接口，测试和外部智能体使用 |

界面组件用 `@/ui`（按钮、滑杆、数值框、下拉、取色、菜单、对话框、提示、`ResourceBrowser` 等），颜色尺寸只用 `styles/tokens.css` 中的变量，图标用 `lucide-react`。区域样式用 CSS Modules（`*.module.css`），避免互相影响。

### 登记分工

| 左侧面板（order） | 区域 | | 右侧属性页（order） | 区域 |
|---|---|---|---|---|
| 媒体 10 | D | | 文本 0 | E |
| 音频 20 | E | | 字幕 5 | F |
| 文本 30、贴纸 40 | E | | 画面 10（含抠像、蒙版、背景） | D |
| 特效 50、转场 60 | E | | 音频 20、变速 30、动画 40、调节 50 | D |
| 字幕 70 | F | | 特效/滤镜/贴纸参数 60 | D |
| 滤镜 80 | E | | 选中转场、未选中时的草稿参数 | D（在 Inspector 内） |
| 调节 90 | D | | AI 助手：`sidePanel`，开关按钮用 `topBarItem` | F |

| 动作 ID 前缀 | 区域 | 快捷键范围 |
|---|---|---|
| `edit.` | 基础（已完成） | 撤销恢复、复制剪切粘贴、副本、删除、全选、Esc |
| `timeline.` | C | 分割 `Mod+B`、左右裁剪 `Q` `W`、磁吸 `P`、吸附 `N`、联动、缩放 `Mod+Equal/Minus` `Shift+Z`、编组 `Mod+G`、复合 `Alt+G`、标记 `M`、上下片段跳转 |
| `player.` | D | `Space`、方向键逐帧、`J K L`、`Home End`、全屏 |
| `workspace.` | D | 导入 `Mod+I`、导出 `Mod+E`、快捷键列表 |
| `ai.` | F | AI 助手 `Mod+K` |

### 画布与播放器

`Player`（D）自建 `<canvas>` 交给 `media.player.attach()`，每次挂载都要新建元素（WebGL 上下文只能取一次）。D 按草稿比例算显示尺寸并调用 `setViewport`。手柄位置用 `clipBox(evaluateClip(clip, local), canvas, size)`：视频图片的 `size` 为素材宽高，复合片段为画布，文字贴纸为 `services().content.measure()`。画布上直接编辑文字时，用 `setRenderOptions({ hiddenClipIds })` 隐藏原文字。

## 6. 引擎接口

签名见 `apps/web/src/contracts/{render,media,storage,slots}.ts`，注释即规格。补充语义：

**取帧规则**（B）：取「显示时间戳 ≤ `sourceMs` + `FRAME_TOLERANCE_MS`」的最后一帧。`stream` 为片段 ID，同一素材的两个片段各自解码；同一片段在画面中出现多次（复合片段被复用）时为 `片段ID#n`，`retain` 只看 `#` 之前的部分；背景图片为 `background:素材ID`。帧在同一 `stream` 下一次请求前有效，A 收到即上传，不 close。`getFrame` 在任何情况下（包括流被 `retain` 释放）都必须结束。

**画面片段处理顺序**（A）：取帧并转正 → 裁剪与旋转 → 翻转 → 色度抠图 → 智能抠像 → 调节 → LUT → 滤镜 → 片段特效 → 蒙版 → 动画与变换 → 不透明度 → 混合模式。特效、滤镜、调节轨作用于其下方已合成的整幅画面。`bypassLooks` 跳过调节、LUT、滤镜和所有特效。

**裁剪旋转**：`crop.angle` 绕裁剪框中心旋转，仅在四角会露空时放大（`cropZoom`，由 `@/engine/render` 导出）。贴纸的翻转由 A 处理。

**蒙版几何**（A 画，D 画手柄）：坐标系为裁剪后的片段画面，中心 (0,0)、边缘 ±0.5。先平移到 `(x, y)` 再按像素空间旋转 `rotation`。

- `linear`：保留分界线上方（局部 y < 0）；
- `mirror`：保留 |局部 y| < `height`/2 的带；
- `circle` `rectangle` `heart` `star`：内接于 `width × height` 的框（分别乘画面宽、高）；
- `feather` = 1 时过渡宽度为画面短边的一半，向内外各一半；`roundness` = 1 时圆角为框短边的一半；`invert` 取反。

**智能抠像**：F 的遮罩 R 通道为前景不透明度，A 负责羽化、扩张、反选和描边。没有遮罩（返回 null）时按未抠像显示。

**文字**（E）：位图只含文字本身及其动画；位置、缩放、旋转、不透明度、混合由 A 处理。`resolution` 要随 `transform.scale` 提高。渲染代码不得依赖 DOM，以便在 Worker 中导出。

**声音处理顺序**（B）：取样与倒放 → 变速（`preservePitch` 决定是否保持音调）→ 变调 → 降噪 → 响度统一 → 变声 → 增益（`gainAt`：音量关键帧、淡入淡出、外层复合片段）→ 混音与限幅。播放和 `renderAudio` 结果一致。

**导出**（B）：音频优先 AAC（`mp4a.40.2`），不可用时用 Opus；本机测试环境没有 AAC 编码。取消用 `AbortSignal`。

**持久化**（基础，已完成）：草稿存 IndexedDB，素材文件按内容指纹存 OPFS。`files.get(asset)` 统一处理本地文件、内置资源和 URL。内置音乐音效的 `source.kind` 为 `resource`，文件由 E 的 `resolveResource` 提供。

## 7. 运行与测试

```bash
npm run dev                # http://127.0.0.1:8700，PORT=… 换端口；本机文件监听名额不足，加 POLL=1 才能热更新
npm run typecheck && npm test
npm run fixtures           # 生成测试素材（自动跳过已生成的）
E2E_PORT=8711 E2E_TMP=<自己的临时目录> npx playwright test -c tests/playwright.config.ts tests/e2e/render
```

- 端口：测试 A 8711、B 8712、C 8713、D 8714、E 8715、F 8716；开发服务器各加 10（8721…8726）。
- e2e 默认先构建独立产物再测，不受别人热更新影响。别人的半成品导致构建失败时稍等重试；不要替别人修。
- 临时用例：把 `*.spec.ts` 放进自己的临时目录，用 `E2E_DIR` 指向它（目录需 `{"type":"module"}` 的 `package.json` 和指向仓库的 `node_modules` 链接）。
- `tests/support/app.ts`：`test` 夹具提供 `app`（新建草稿、导入素材、执行命令、定位、取像素、读条码帧号），控制台有错误即失败。
- `tests/support/video.ts`：核对成片：流信息、第 n 帧像素、条码帧号、音频响度。

**测试素材**（`tests/fixtures/media`，真值见 `manifest.json`）

| 文件 | 特点 |
|---|---|
| `counter.mp4` `portrait.mp4` `sixty.mp4` `long-gop.mp4` `vp9.webm` `counter.mov` `counter.mkv` | 中央大号帧号；底部 12 格条码，第 k 格亮 = 帧号第 k 位；整秒开头 0.1 秒闪白并响提示音（`sixty` 无声） |
| `vfr.mp4` | 可变帧率：前 60 帧连续，之后每 3 帧留 1 帧；时间戳 = 帧号/30 |
| `rotated.mp4` | 横向编码带旋转元数据，应显示为 360×640，条码在底部 |
| `greenscreen.mp4` | 纯绿背景，橙色圆右移 |
| `alpha.png` `anim.gif` `photo.jpg` `photo.webp` `square.png` | 透明圆环、1 秒 10 帧动图、静态图 |
| `beat-120bpm.wav` `music.mp3` `speech-gaps.wav` `tone.m4a` | 120 BPM；和弦；有声段 0–1.5、2.5–4、5.2–7 秒；440Hz |
| `warm.cube` `broken.mp4` | LUT；损坏文件，应给出明确提示 |
