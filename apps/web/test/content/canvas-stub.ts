/** 单元测试在 Node 中运行，没有 canvas：用固定字宽代替测量（中文 1 倍字号，其余 0.5 倍） */
class Context {
  font = '10px x';
  measureText(text: string) { const px = Number(/([\d.]+)px/.exec(this.font)![1]); return { width: [...text].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e7f ? 1 : 0.5) * px, 0) }; }
}
(globalThis as Record<string, unknown>).OffscreenCanvas ??= class { width = 1; height = 1; getContext() { return new Context(); } };
export {};
