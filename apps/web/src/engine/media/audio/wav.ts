/** 16 位 PCM 的文件头 */
export function wavHeader(samples: number, { sampleRate, channels }: { sampleRate: number; channels: number }): Uint8Array<ArrayBuffer> {
  const frame = channels * 2, v = new DataView(new ArrayBuffer(44)), size = Math.min(0xffffffff - 36, samples * frame), text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 36 + size, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * frame, true); v.setUint16(32, frame, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, size, true);
  return new Uint8Array(v.buffer);
}
/** 单声道采样写成 WAV 文件 */
export function wavBlob(chunks: readonly Float32Array[], sampleRate: number): Blob {
  const total = chunks.reduce((n, c) => n + c.length, 0), out = new Int16Array(total);
  let at = 0;
  for (const c of chunks) { for (let i = 0; i < c.length; i++) out[at + i] = Math.max(-1, Math.min(1, c[i]!)) * 32767; at += c.length; }
  return new Blob([wavHeader(total, { sampleRate, channels: 1 }), out], { type: 'audio/wav' });
}
