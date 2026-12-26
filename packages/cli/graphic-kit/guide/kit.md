# @opencut/kit 速查

**时间** `useClock()` 返回 `c`，单位毫秒
| | |
|---|---|
| `c.ms` `c.durationMs` `c.fps` | 当前时刻、总时长、帧率 |
| `c.at(从, 用时=600, 缓动=ease.out)` | 0 → 1 |
| `c.spring(从, { bounce=0.15, settleMs=650 })` | 0 → 1，略微过冲 |
| `c.hit(时刻, 用时=200)` | 正好在这一刻到 1，提前起步 |
| `c.exit(用时=420, 提前=0)` | 片段末尾 0 → 1；`提前` 不同，元素就先后离开 |
| `c.words(词[], 用时)` | 每个词的进度，词为 `{ text, ms }`，来自逐词时间 |
| `retime(词[], 起点)` | 整组词平移到新的起点；起点开放成 `time` 参数 |
| `c.beat(拍点[], 衰减=260)` | 拍点上为 1，随后落到 0 |
| `c.drift(种子, 周期=5200)` | -1..1 的缓慢游移 |

`ease`：`out` 入场、`in` 退场、`inOut` 移动、`wipe` 划过。另有 `lerp` `clamp` `rand(种子)` `spread(整句, 从, 到)`。

**版式** `useStage()` 返回 `{ w, h, u, portrait, landscape, safe, type: { hero, title, body, note }, hair }`。`u` 为短边的 1%。
- `place({ w, h }, { around, avoid, within: safe, gap, prefer })` 在目标旁边找一块不挡东西的位置
- `bounds(点[], 外扩)` `overlap(框, 框)` `toPixels(点, stage)`

**文字** `font('noto-serif-sc')` 在模块顶层调用，返回字体名。`useFit(文字或多行, { family, weight, width, max, spacing })` 返回放得下的字号。`useLines(文字, { …同上, height, min, maxLines })` 会折行：返回 `{ lines, size, width }`，`width` 是量出来的实际宽度，回车和 / 也算分行。`splitLines(文字, 行数)` 在标点处断开。`edge(字号)` 作 `textShadow`，让浅色字在亮处站得住。`formatNumber(值, { digits, wan })` `digitsOf(值)`。`measure(文字, { family, weight, size, spacing })` 量宽度，先调用 `useGlyphs(文字, family, weight)` 等字体载入。

**颜色** `mix(a, b, t)` `alpha(色, 不透明度)` `contrast(a, b)` `inkOn(底色)` `luminance`。

**图表** `scale([0, max], [底, 顶])` `ticks(0, max, 4)` `bands(根数, 宽, 间隙)` `linePath(点[])`。

**画线** `<Canvas w h>` 铺满画布的 svg。`<Draw d to from stroke strokeWidth />` 沿路径生长。`swash(宽, 高, 进度, 种子)` 马克笔一笔的填充路径。

**底衬** `<Shade rect from="left|right|top|bottom|band|around" strength />` 把那一侧压暗，没有边界。

**轨迹** `smoothTrack(点[])` `trackAt(点[], ms, stage)` 返回目标中心和宽高（像素）。
