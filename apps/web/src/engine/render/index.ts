import type { RenderEngine } from '@/contracts';
import { drawPreview } from './preview.ts';
import { WebglRenderer } from './renderer.ts';

export { cropZoom } from './geometry.ts';
export { onRenderProblem } from './problems.ts';
export const createRenderEngine = (): RenderEngine => ({
  createRenderer: (canvas, deps) => new WebglRenderer(canvas, deps),
  drawPreview,
});
