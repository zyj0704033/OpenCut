/** 解析时间输入：12.5、1:30、00:01:02、00:00:05:12（末段为帧）。无法识别时返回 null */
export function parseTimecode(text: string, fps: number): number | null {
  const t = text.trim().replace(/[：]/g, ':').replace(/[;；]/g, ':').replace(/s$/i, '');
  if (!/^\d+(\.\d+)?$|^\d+(:\d+){1,3}(\.\d+)?$/.test(t)) return null;
  const parts = t.split(':').map(Number);
  const frames = parts.length === 4 ? parts.pop()! : 0;
  return Math.round(parts.reduce((sum, p) => sum * 60 + p, 0) * 1000 + (frames * 1000) / fps);
}
