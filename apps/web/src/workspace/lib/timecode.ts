/** 解析时间输入：单个数为秒（12.5），带冒号的与播放器显示一致、从右往左读，末段为帧（19:23、01:30:00、00:00:05:12）；末段带小数点则为秒（1:30.5）。无法识别时返回 null */
export function parseTimecode(text: string, fps: number): number | null {
  const t = text.trim().replace(/[：]/g, ':').replace(/[;；]/g, ':').replace(/s$/i, '');
  if (!/^\d+(\.\d+)?$|^\d+(:\d+){1,3}(\.\d+)?$/.test(t)) return null;
  const parts = t.split(':').map(Number);
  const frames = parts.length > 1 && !t.includes('.') ? parts.pop()! : 0;
  return Math.round(parts.reduce((sum, p) => sum * 60 + p, 0) * 1000 + (frames * 1000) / fps);
}
