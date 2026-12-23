import type { Params } from '@opencut/core';
import { FILTERS } from './shaders.ts';

/** 示例画面：天空、远山、落日与前景人影，能看出调色和位移 */
function sample(g: CanvasRenderingContext2D, w: number, h: number, night = false): void {
  const sky = g.createLinearGradient(0, 0, 0, h);
  for (const [o, c] of (night ? [[0, '#101a3d'], [0.7, '#41518c'], [1, '#8d6c9b']] : [[0, '#4a90c2'], [0.6, '#f3c98b'], [1, '#e08a5b']]) as [number, string][]) sky.addColorStop(o, c);
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  g.fillStyle = night ? '#f4f1d6' : '#fff1c9'; g.beginPath(); g.arc(w * 0.68, h * 0.4, w * 0.11, 0, 7); g.fill();
  g.fillStyle = night ? '#24305c' : '#5c7f8f'; g.beginPath(); g.moveTo(0, h * 0.72); g.lineTo(w * 0.3, h * 0.42); g.lineTo(w * 0.6, h * 0.7); g.lineTo(w * 0.82, h * 0.54); g.lineTo(w, h * 0.68); g.lineTo(w, h); g.lineTo(0, h); g.fill();
  g.fillStyle = night ? '#121a36' : '#2f5a4a'; g.fillRect(0, h * 0.76, w, h * 0.24);
}
export function drawPreview(id: string, _params: Params, target: HTMLCanvasElement, progress: number): boolean {
  const g = target.getContext('2d')!, { width: w, height: h } = target, p = progress;
  g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.filter = 'none';
  g.fillStyle = '#111'; g.fillRect(0, 0, w, h);
  const filter = FILTERS[id];
  if (filter) {
    sample(g, w, h);
    const image = g.getImageData(0, 0, w, h), d = image.data;
    for (let i = 0; i < d.length; i += 4) { const [r, gr, b] = [d[i]! / 255, d[i + 1]! / 255, d[i + 2]! / 255]; for (let c = 0; c < 3; c++) d[i + c] = 255 * (filter[c]! * r + filter[4 + c]! * gr + filter[8 + c]! * b + filter[12 + c]!); }
    g.putImageData(image, 0, 0);
    return true;
  }
  switch (id) {
    case 'effect_blur': g.filter = `blur(${w * 0.03}px)`; sample(g, w, h); g.filter = 'none'; return true;
    case 'effect_rgb_split': {
      const shift = w * 0.03 * (0.4 + Math.abs(Math.sin(p * 40)));
      g.globalCompositeOperation = 'lighter';
      for (const [c, dx] of [['#f00', -shift], ['#0f0', 0], ['#00f', shift]] as const) {
        const layer = new OffscreenCanvas(w, h), lg = layer.getContext('2d') as unknown as CanvasRenderingContext2D;
        sample(lg, w, h); lg.globalCompositeOperation = 'multiply'; lg.fillStyle = c; lg.fillRect(0, 0, w, h); g.drawImage(layer, dx, 0);
      }
      g.globalCompositeOperation = 'source-over'; return true;
    }
    case 'transition_dissolve': sample(g, w, h); g.globalAlpha = p; sample(g, w, h, true); return true;
    case 'transition_push': g.save(); g.translate(-w * p, 0); sample(g, w, h); g.translate(w, 0); sample(g, w, h, true); g.restore(); return true;
    case 'anim_fade_in': g.globalAlpha = p; sample(g, w, h); return true;
    case 'anim_fade_out': g.globalAlpha = 1 - p; sample(g, w, h); return true;
    case 'anim_zoom_in': case 'anim_breathe': { const k = id === 'anim_zoom_in' ? 0.3 + 0.7 * p : 1 + 0.08 * (1 - Math.cos(p * 6.283)); g.translate(w / 2, h / 2); g.scale(k, k); g.translate(-w / 2, -h / 2); sample(g, w, h); return true; }
    default: return false;
  }
}
