# 写法与约束

一个项目是一个文件夹：`index.tsx` 默认导出组件，`graphic.json` 写尺寸、时长、`props`、`params`。组件收到的就是 `props`。

```tsx
import { AbsoluteFill } from 'remotion';
import { font, useClock, useStage, useFit, edge } from '@opencut/kit';

const TITLE = font('noto-serif-sc'); // 模块顶层

export default function Mark({ text, hitMs, accent }: { text: string; hitMs: number; accent: string }) {
  const c = useClock(), s = useStage();
  const size = useFit(text, { family: TITLE, weight: 900, width: s.safe.w, max: s.type.hero });
  const p = c.spring(hitMs - 80), out = c.exit(320);
  return (
    <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center' }}>
      <div style={{ overflow: 'hidden' }}>
        <div style={{ fontFamily: TITLE, fontWeight: 900, fontSize: size, color: accent, textShadow: edge(size), translate: `0 ${(1 - p + out) * 110}%` }}>{text}</div>
      </div>
    </AbsoluteFill>
  );
}
```

```json
{ "durationMs": 2400,
  "props": { "text": "三倍", "hitMs": 600, "accent": "#FFC21A" },
  "params": [
    { "key": "text", "label": "文字", "type": "text" },
    { "key": "hitMs", "label": "出现", "type": "time" },
    { "key": "accent", "label": "颜色", "type": "color" }] }
```

**必须**
- 画面只由当前帧决定。不用 CSS 动画、`transition`、`setTimeout`、`Math.random`、`Date`；随机用 `rand(种子)`。
- 背景透明：最外层不设背景。整屏动效除外。
- 尺寸从 `useStage()` 算，不写死像素，横竖屏都成立。
- 不联网，不引用外部图片。图形用 SVG 或 CSS 画，数据写进 `props`。
- 只用 `react`、`remotion`、`@opencut/kit` 和自己的文件。

**值得知道**
- 时刻都是相对动效开头的毫秒。`graphic_context` 从哪一刻取，动效就放在哪一刻，数字可直接填。
- 逐词出现：词和时刻放进 `table`，第一个词的时刻另设一个 `time` 参数，用 `retime` 平移。口播剪过后只有 `time` 参数能重新对齐，表里的不能。
- 出现得最自然的方式往往是遮罩：外层 `overflow: hidden`，内层平移；或 `clipPath: inset()` 从一侧划开。
- 线用 `<Draw d to from />`：`to` 推进是长出来，`from` 推进是从尾部收走。
- 跟随物体：`tracks[].points` 直接放进 `props`，不必开放成参数（没人会手改几十行坐标），`trackAt(smoothTrack(points), clock.ms, stage)` 得到像素位置。圈跟着走，文字停在原处。
- 从物体后面出来：把背后那一层用 `maskImage` 的 `radial-gradient` 挖掉物体的轮廓，前面的一层照常画，见 `orbit-words`。
- 立体：CSS 的 `perspective` 加 `preserve-3d` 适合少量文字；有镜头运动、遮挡和影子时自己算投影，见 `pull-back`。镜头推拉按倍数过渡（对 log 插值），速度才均匀。
- 大面积模糊、混合模式、几百个带阴影的元素会让渲染很慢。`mixBlendMode` 只作用于动效内部，不会与视频混合。
- 改代码后，把 `props` 里新增的值也补进 `graphic.json`。

类型检查（可选）：工作区根目录有 `tsconfig.json`，`npx tsc -p .` 即可。
