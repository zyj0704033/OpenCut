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
| E 内容库 | `apps/web/src/content/**`、`packages/core/src/catalog/builtin/content/**`、`apps/web/public/content/**` | `register(app)`、`createContentRenderer(deps)`、`resolveResource(id)`、示例工程；成片模板在 `catalog/builtin/content/project-templates.ts` |
| F 智能 | `apps/web/src/{ai,arena}/**`、`apps/web/public/ai/**`、`packages/cli/**`（命令行、MCP 与评测服务） | `register(app)`、`createMatteProvider()`、`createFaceProvider()`、`createObjectTracker()` |

每个区域的测试放在 `apps/web/test/<区域>/*.test.ts`（单元）和 `tests/e2e/<区域>/*.spec.ts`（浏览器），区域名为 `render media timeline workspace content ai arena`。

导出的函数名、参数和文件路径（各区 `index.ts`）不可改名，`app/bootstrap.ts` 依赖它们。区内其他文件可随意重组。

**依赖**：装新包前确认许可宽松（MIT / BSD / Apache-2.0 / ISC / OFL；不用 GPL / LGPL / MPL）。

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
            FrameSource(B)   MatteProvider / FaceProvider(F)
```

预览、导出、封面、AI 看图都调用同一个 `Renderer`；声音都走 `renderAudio` / 播放共用的同一套处理。

## 3. core：`@opencut/core`

纯函数与命令，无浏览器依赖。常用入口：

| 用途 | 导出 |
|---|---|
| 帧网格 | `alignToFrame` `frameToMs` `msToFrame` `formatTimecode` |
| 变速映射 | `clipToSourceTime` `sourceToClipTime` `clipRateAt` `averageRate` |
| 某时刻取值 | `resolveClip(draft, sequenceId, clip, timeMs)`（关键帧 + 跟随，画布与命中判断用它）；`evaluateProperty` `evaluateClip` `evaluateGain` `activeAnimations` |
| 某时刻画面 | `buildScene(draft, sequenceId, timeMs)` → 从下到上的图层，关键帧、变速、定格、倒放、转场余量、复合片段都已换算 |
| 声音与解码计划 | `collectAudio` `collectVideo`，复合片段已展开；混音传 `{ crossfade: true }` |
| 蒙版 | `combineMasks` `activeMasks` `hasMask` |
| 防抖 | `stabilizeAt` `stabilizeZoom` `stabilizeCoverage`；`encodeCamera` |
| 跟踪 | `objectsIn` `targetOnCanvas` `maskTarget` `ownTransform` `ownMask`；`encodeObject` |
| 人脸 | `FACE_PARTS` `facePoint` `facePartPoints` `faceFromMesh` `sourceToPicture` |
| 节拍 | `clipBeats(draft, clip)`：片段的踩点，没有则为素材自带节拍 |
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

**内置配乐与音效**：`add_clip`、`replace_clip_asset` 的 `assetId` 可直接写 `music_…` / `sfx_…`，核心自动登记素材并带上时长与节拍；`add_asset`、粘贴、模板同样如此。`set_beats` 不给 `beatsMs` 即用自带节拍踩点。

**属性路径**：蒙版和特效可用序号代替 ID，如 `masks.0.x`、`effects.0.params.intensity`；`mask.x` 等同 `masks.0.x`。读写函数和命令都接受，但 `clip.keyframes` 的键总是 ID，界面查关键帧用 `keyframesOf(clip, path)`。

**入出场动画与转场**：片段与邻居之间有转场时，紧邻的一侧不播放入场或出场动画，由转场代替，画面不会被藏起；动画设置保留，删除转场后恢复。`buildScene` 已处理，界面用 `replacedAnimations(clips, index)` 提示。

**转场中的原声**：`transition.audioCrossfade`（新转场默认开）时，两段在转场窗口内用选区外余量交叉淡化，余量不足则缩短，没有余量则直切；该侧的淡入淡出让位。只作用于视频轨片段自带的声音，已分离的音频不受影响。分析声音内容（字幕、静音）时不要传 `crossfade`。

**拖动预览**：`preview()` 用 `quick` 试运行，跳过逐片段的完整校验；提交时仍会校验。同一批命令里被搬空的轨道自动清除，只有显式 `add_track` 的空轨道会保留。

**切割与联动**：画面与分离出的声音成对联动。任何切开片段的命令都用 `ops.splitAt`，联动会自动接到右半段上。波纹删除跨过文字、贴纸、滤镜等片段时用 `shortenAcross` 缩短，不切成两段；带逐词时间的字幕只去掉被剪掉的词。

**整组字幕**：同一次生成的字幕共用 `caption.groupId`。`uiStore.captionSync`（默认开）时，样式、位置、缩放、旋转都改整组，用 `captionPeers`、`transformCalls`。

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
| `createProject` `openProject` `closeProject` `openArena` `saveNow` | 草稿生命周期，返回是否成功。离开前都会先保存，存不下来时由用户决定；保存失败会自动重试 |
| `ownership` | 用浏览器锁 `opencut:<草稿ID>` 保证一份草稿只在一个窗口编辑；另一窗口接手时，这边先保存再让出。没有编辑权时不写入；有草稿打开时不清理素材 |
| `patchRenderOptions` | 预览的临时画法：隐藏片段、对比原图、`settled`（刚加的动画文字先显示入场后的样子） |
| `window.opencut` | 自动化接口，测试和外部智能体使用 |

界面组件用 `@/ui`（按钮、滑杆、数值框、下拉、取色、菜单、对话框、提示、`ResourceBrowser` 等），颜色尺寸只用 `styles/tokens.css` 中的变量，图标用 `lucide-react`。区域样式用 CSS Modules（`*.module.css`），避免互相影响。

### 动效片段：`@/graphics`

设计见 [0003](decisions/0003-graphics-as-code.md)。渲染好的透明视频是普通素材，另带 `graphic`（源码与参数）。

- `service.ts` 请求本机渲染（`renderGraphic` 出视频，`renderStills` 出检查用的静图）；`place.ts` 的 `addGraphic` 放上时间线或换掉片段，`realign` 重新对齐；`edits.ts` 管理还没体现在画面上的改动。
- 面板里的改动先留在 `graphicStore`：很快画出播放头处的一帧（`RenderOptions.stand` 临时顶替那段画面），停手 3 秒后渲染整段，成功才用 `replace_graphic` 写入草稿，因此草稿里的参数与画面总是一致。这期间的撤销和重做经 `editorStore` 的 `held` 先交给它；要用到最终画面的操作（导出）先 `settleEdits`。
- `ask.tsx` 生成复制给智能体的话：`openMakeGraphic` 新做一段，动效面板里的输入框修改现有的一段。
- `replace_graphic` 只改一个片段，旧版本没人用时一并移除；同一画面、参数不同的素材各存一份。
- `delete_ranges` 跨过动效时缩短结尾，不切成两段。core 的 `realignGraphic` 算出对齐所需改动，`refitGraphic` 算出按现在长度重做所需改动。
- 本机一侧在 `packages/cli/src/graphic/`：`protocol.ts` 是与网页的约定；`service.ts` 处理请求，`workspace.ts` 管工作区、源码校验和信任记录，`renderer.ts` 在单独的进程 `worker.ts` 里渲染，`agent.ts` 是给智能体的五个操作。它们在网页里的那一半是 `ai/live/graphic.ts`。
- 智能体带 `clipId` 重新渲染时，用户在面板里改过、它这次没有明说要改的参数沿用用户的值，还没画完的改动也算；写入前再核对一次，期间又变了就重画。
- `packages/cli/graphic-kit/`：`kit/` 是动效里可引用的 `@opencut/kit`，`guide/` 是准则，`examples/` 是范例。改动 kit 不影响已渲染的片段，但会影响它们下次渲染，因此只增加、不改变已有函数的含义。
- 首页的「动效示例」在 `content/graphic-demo/`，由 `scripts/graphic-demo/` 生成；改了其中的源码要重新渲染。
- 查询和摘要不带源码；新代码输出素材给模型前用 `withoutSource`。

### 登记分工

| 左侧面板（order） | 区域 | | 右侧属性页（order） | 区域 |
|---|---|---|---|---|
| 媒体 10 | D | | 动效 -10（`graphics`）、文本 0 | E |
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

**画面片段处理顺序**（A）：取帧并转正 → 防抖 → 裁剪与旋转 → 翻转 → 色度抠图 → 智能抠像 → 美颜（先形变后磨皮美白） → 调节 → LUT → 滤镜 → 片段特效 → 蒙版 → 动画与变换 → 不透明度 → 混合模式。特效、滤镜、调节轨作用于其下方已合成的整幅画面。`bypassLooks` 跳过美颜、调节、LUT、滤镜和所有特效。

**裁剪旋转**：`crop.angle` 绕裁剪框中心旋转，仅在四角会露空时放大（`cropZoom`，在 core）。贴纸的翻转由 A 处理。

**透明视频**（B）：带透明通道的 WebM（VP8/VP9，`AlphaMode=1`）导入时标记 `asset.hasAlpha`。浏览器解码器不输出透明通道，`engine/media/video/alpha.ts` 用第二个解码器解它，与画面合成一帧带透明的 `VideoFrame`（未预乘），因此预览、导出、缩略图、分析都不必另作处理；上传到显卡时预乘。两路的关键帧位置可能不同，各自记录。透明视频不生成代理，也不遮挡下层；旧草稿没有标记时，渲染器解出画面后自行识别。

**省去看不见的工作**（A）：被不透明画面完整盖住的图层与背景不解码、不上传、不绘制；最后一个需要读回画面的步骤之后，内容直接画到画布。新增步骤时保持这一点，`apps/web/test/render/engine.test.ts` 中的性能预算会检查。渲染中需要告诉用户的问题用 `reportProblem`，每个只提示一次。

**蒙版几何**（A 画，D 画手柄）：坐标系为裁剪后的片段画面，中心 (0,0)、边缘 ±0.5。先平移到 `(x, y)` 再按像素空间旋转 `rotation`。

- `linear`：保留分界线上方（局部 y < 0）；
- `mirror`：保留 |局部 y| < `height`/2 的带；
- `circle` `rectangle` `heart` `star`：内接于 `width × height` 的框（分别乘画面宽、高）；
- `feather` = 1 时过渡宽度为画面短边的一半，向内外各一半；`roundness` = 1 时圆角为框短边的一半；`invert` 取反。

一个片段最多 8 个蒙版，从第一个起依次合并，`combineMasks` 是计算标准。设已有结果为 a，本蒙版为 b（已乘 `opacity`）：`add` a+b−ab，`subtract` a(1−b)，`intersect` ab（`opacity` 降低时向不裁切过渡），`exclude` a+b−2ab。第一个为 `add`、`exclude` 时从空白开始，为 `subtract`、`intersect` 时从整幅画面开始。`enabled` 为 false 的跳过。

**智能抠像**：F 的遮罩 R 通道为前景不透明度，A 负责羽化、扩张、反选和描边。没有遮罩（返回 null）时按未抠像显示。

**文字**（E）：位图只含文字本身及其动画；位置、缩放、旋转、不透明度、混合由 A 处理。`resolution` 要随 `transform.scale` 提高。渲染代码不得依赖 DOM，以便在 Worker 中导出。

**字体**（E）：导入的字体按文件内容取名，不按素材 ID，两个草稿的 `asset_1` 不会混用；画布测量前要先等字体就绪。Worker 会记住某个字体串当时的查找结果，因此字体串末尾带 `fontEpoch()`，有新字体加载后随之变化。

**声音处理顺序**（B）：取样与倒放 → 变速（`preservePitch` 决定是否保持音调）→ 变调 → 降噪 → 响度统一 → 变声 → 增益（`gainAt`：音量关键帧、淡入淡出、外层复合片段）→ 混音与限幅。播放和 `renderAudio` 结果一致。

**变声的余音**：回声、混响在片段结束后继续响完再停（`tailMs`）；结尾淡出到无声的没有余音，超出时间线末尾的部分不导出。

**导出**（B）：在单独的线程里渲染、编码、写盘（`engine/media/export`），界面不卡，页面切到后台也不变慢；线程打不开时退回界面线程。因此 A 的渲染器、E 的文字贴纸和 `OpfsAssetFiles` 不能依赖 DOM 与 `@/store`，抠像、人脸、矢量图栅格化、浏览器整段解码由线程请界面代办。音频优先 AAC（`mp4a.40.2`），不可用时用 Opus，`getCapabilities().audioCodecs` 说明实际会用哪种；本机测试环境没有 AAC 编码。取消用 `AbortSignal`。

**预览的取舍**（B）：播放吃力时先降低预览分辨率（`playbackStore.previewScale`，停下恢复为 1）再丢帧；定位要等较久时先画最接近的一帧，`seek` 仍在准确画面出来后才完成。超过 1080p 的素材自动生成 720p 代理，只在没有前台取帧的间隙进行；缩略图同样让路。

**持久化**（基础，已完成）：草稿存 IndexedDB，素材文件按内容指纹存 OPFS。`files.get(asset)` 统一处理本地文件、内置资源和 URL。内置音乐音效的 `source.kind` 为 `resource`，文件由 E 的 `resolveResource` 提供。

## 7. 第二轮功能：谁做什么

草稿字段、命令、求值、迁移和测试已在 core 完成。下表是各区要补的实现；区名对应关系：picture = A，media = B，editor = C + D，content = E，ai = F。

| 功能 | core 已提供 | picture | media | editor | content | ai |
|---|---|---|---|---|---|---|
| 多蒙版 | `clip.masks[]`；`add_mask` `update_mask` `remove_mask` `set_mask` | 按 `combineMasks` 合并 | — | 蒙版列表、合并方式、选中蒙版的手柄 | — | — |
| 防抖 | `clip.stabilize`；`save_motion` `set_stabilization`；`SceneLayer.stabilize` | 取样时套用修正 | `media.camera.analyze` | 开关、强度、分析进度、裁切提示 | — | 工具 `stabilize_video` |
| 跟踪 | `clip.follow` `mask.follow`；`set_follow` `rename_motion` `remove_motions`；查询 `list_motions` | 无需改动，`clip` 已代入 | — | 画布框选目标、进度、绑定与解绑 | — | `services().tracker`、工具 `track_object` |
| 美颜 | `clip.beauty`；`set_beauty` | 磨皮美白与形变着色器 | — | 「美颜」设置 | — | `services().faces` |
| 转场原声 | 区间与增益 | — | 混音已接入，补听感与播放一致性测试 | 转场面板开关 | — | — |
| 仅音频导出 | `contracts/media.ts` 的 `AudioFormat` 等 | — | `m4a`、采样率、声道 | 导出对话框 | — | — |
| 成片模板 | 类型 `projectTemplate`；`apply_project_template` | — | — | 首页入口照旧 | 模板内容与面板；空槽占位图 | 智能工具 `apply_template` 可保留，用于没有素材时补占位图 |
| 配乐节拍 | 见 §3 | — | — | 用 `clipBeats` 显示与吸附 | 音频面板 | 提示词说明可直接卡点 |

镜头运动、目标跟踪、人脸关键点都由 picture 在 `apps/web/src/engine/analysis` 中实现；`ai/{faces,tracker}.ts` 与 `engine/media/camera.ts` 只转发，ai 与 media 不必另写。接口见 `contracts/motion.ts`。

**界面归属（以此为准，优先于各自任务说明）**：多蒙版、防抖、跟踪、美颜的属性面板和画布交互全部由 editor 实现，直接按 `contracts/motion.ts` 对接，不必等分析器完成。picture 不加属性面板；收尾时若发现 editor 尚未做某一项，才补上缺的那一项，动手前先重读 `workspace/inspector`。`contracts/motion.ts` 的签名保持稳定。

**运动数据**存于 `draft.motions`，归素材所有：片段分割、复制、裁剪都不必改它。`camera` 供防抖，`object` 为一个跟踪目标。数据经量化压缩（30 帧约 200 字节），不进入摘要、变化说明和 `get_clip`；要看轨迹用 `list_motions`。新代码输出 `draft` 给模型前也要避开它。

**防抖**：`analyze` 的范围取片段选区；`strength` 随时可改，不必重新分析。同一份数据共用一个放大倍数，因此分割后画面大小不变。`stabilizeCoverage` < 1 表示片段延长到了未分析的部分，应提示重新分析。修正在裁剪之前，作用于素材画面：绕中心放大 `scale`、顺时针转 `rotation`、再平移 `(x, y)`（占素材宽高）。抠像遮罩、人脸点也来自素材画面，要套用同一修正。

**跟踪**：流程为框选 → `tracker.track` → `save_motion`（`kind: 'object'`）→ `set_follow`。跟随后，片段自己的 `transform`（含关键帧）表示「目标处于绑定时位置」的摆放，显示位置由 `resolveClip` 算出。拖动跟随中的片段时，用 `ownTransform(想要的变换, follow, targetOnCanvas(…), canvas)` 换算后再写入；蒙版用 `maskTarget` 与 `ownMask`。目标按所在片段此刻的位置、裁剪、变速、防抖计算；目标片段被分割后自动接续，看不到目标时停在最后位置。目标与跟随者须在同一时间线，只把其中一个放进复合片段会解除效果。

**画面分析**：防抖与跟踪每次分析独占一个 Worker 和一路解码（`engine/analysis/feed.ts`），取消即终止；算法在 `analysis/lib`，不依赖浏览器，可在 Node 中测试。人脸模型随应用分发，不联网。裁切余量不足时，防抖先放弃压平缓慢漂移，优先消除快速抖动；晃动特别大时只能减轻。

**人脸**：`faces.getFaces` 与 `mattes.getMatte` 用法相同，请求里带整个 `asset`，缓存以文件内容而非素材 ID 为键，仅在 `beauty` 有非零项时请求。点位布局见 core 的 `faces.ts`，坐标为素材画面 0..1，用 `sourceToPicture` 换到片段画面。

**仅音频导出**：`format` 为 `AUDIO_FORMATS` 之一时忽略画面参数。`m4a` 只在能编码 AAC 时出现在 `getCapabilities().formats`；不要用 Opus 冒充。

## 8. 运行与测试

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
