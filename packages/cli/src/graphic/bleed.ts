import { inflateSync } from 'node:zlib';

export interface Raster { width: number; height: number; /** RGBA，透明度未预乘 */ data: Buffer }

/** 解码浏览器截图：8 位 RGB 或 RGBA、不隔行的 PNG */
export function decodePng(png: Buffer): Raster {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), type = png[25]!, bpp = type === 6 ? 4 : 3, parts: Buffer[] = [];
  if (png.readUInt32BE(0) !== 0x89504e47 || png[24] !== 8 || (type !== 6 && type !== 2) || png[28] !== 0) throw new Error('不支持的截图格式');
  for (let p = 8; p + 12 <= png.length;) { const n = png.readUInt32BE(p); if (png.toString('latin1', p + 4, p + 8) === 'IDAT') parts.push(png.subarray(p + 8, p + 8 + n)); p += n + 12; }
  const raw = inflateSync(parts.length === 1 ? parts[0]! : Buffer.concat(parts), { maxOutputLength: height * (width * bpp + 1) }), stride = width * bpp;
  const out = Buffer.allocUnsafe(stride * height);
  for (let y = 0, from = 0, at = 0; y < height; y++) {
    const filter = raw[from++]!, end = at + stride, up = at - stride;
    if (filter === 0) raw.copy(out, at, from, from + stride);
    else if (filter === 2 && y) for (let i = at, j = from, k = up; i < end; i++, j++, k++) out[i] = raw[j]! + out[k]!;
    else for (let i = at, j = from, x = 0; i < end; i++, j++, x++) {
      const a = x >= bpp ? out[i - bpp]! : 0, b = y ? out[i - stride]! : 0;
      if (filter === 1) out[i] = raw[j]! + a; else if (filter === 2) out[i] = raw[j]! + b; else if (filter === 3) out[i] = raw[j]! + ((a + b) >> 1);
      else { const c = x >= bpp && y ? out[i - stride - bpp]! : 0, p = a + b - c, pa = p > a ? p - a : a - p, pb = p > b ? p - b : b - p, pc = p > c ? p - c : c - p; out[i] = raw[j]! + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
    }
    from += stride; at = end;
  }
  if (bpp === 4) return { width, height, data: out };
  const data = Buffer.allocUnsafe(width * height * 4);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) { data[i] = out[j]!; data[i + 1] = out[j + 1]!; data[i + 2] = out[j + 2]!; data[i + 3] = 255; }
  return { width, height, data };
}

const CELL = 8;
/**
 * 把边缘的颜色铺进透明处（就地修改）。全透明的像素本来是黑色，视频压缩时黑色会渗进相邻的边缘，
 * 叠到浅色画面上就是一圈脏边；铺上附近的颜色后边缘干净，也更省码率。
 */
export function bleed({ width, height, data }: Raster): void {
  const pixels = new Uint32Array(data.buffer, data.byteOffset, width * height), w = Math.ceil(width / CELL), h = Math.ceil(height / CELL);
  // 先按小格求加权平均色，再逐级缩小；空格子从上一级取颜色
  const levels = [{ w, h, sum: new Float32Array(w * h * 4) }], { sum } = levels[0]!;
  let holes = false;
  for (let y = 0, i = 0; y < height; y++) for (let x = 0, row = Math.floor(y / CELL) * w; x < width; x++, i++) {
    if (pixels[i] === 0) { holes = true; continue; }
    const p = i * 4, a = data[p + 3]!, c = (row + (x >> 3)) * 4;
    if (a < 255) { holes = true; if (!a) continue; }
    sum[c]! += data[p]! * a; sum[c + 1]! += data[p + 1]! * a; sum[c + 2]! += data[p + 2]! * a; sum[c + 3]! += a;
  }
  if (!holes) return;
  for (let l = levels[0]!; l.w > 1 || l.h > 1;) {
    const next = { w: Math.ceil(l.w / 2), h: Math.ceil(l.h / 2), sum: new Float32Array(Math.ceil(l.w / 2) * Math.ceil(l.h / 2) * 4) };
    for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) { const a = (y * l.w + x) * 4, b = ((y >> 1) * next.w + (x >> 1)) * 4; for (let k = 0; k < 4; k++) next.sum[b + k]! += l.sum[a + k]!; }
    levels.push(l = next);
  }
  for (let n = levels.length - 1; n >= 0; n--) {
    const l = levels[n]!, up = levels[n + 1];
    for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) {
      const a = (y * l.w + x) * 4, weight = l.sum[a + 3]!;
      if (weight > 0) { for (let k = 0; k < 3; k++) l.sum[a + k]! /= weight; continue; }
      if (up) { const b = ((y >> 1) * up.w + (x >> 1)) * 4; for (let k = 0; k < 3; k++) l.sum[a + k] = up.sum[b + k]!; }
    }
  }
  const little = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1, packed = new Uint32Array(w * h);
  for (let i = 0; i < w * h; i++) { const [r, g, b] = [sum[i * 4]!, sum[i * 4 + 1]!, sum[i * 4 + 2]!]; packed[i] = little ? ((b << 16) | (g << 8) | r) >>> 0 : ((r << 24) | (g << 16) | (b << 8)) >>> 0; }
  for (let y = 0, i = 0; y < height; y++) for (let x = 0, row = Math.floor(y / CELL) * w; x < width; x++, i++) {
    const p = i * 4, a = pixels[i] === 0 ? 0 : data[p + 3]!;
    if (a === 0) { pixels[i] = packed[row + (x >> 3)]!; continue; }
    if (a >= 32) continue;
    // 很淡的像素颜色精度低，往附近的颜色靠一点，免得留下噪点
    const c = (row + (x >> 3)) * 4;
    for (let k = 0; k < 3; k++) data[p + k] = (data[p + k]! * a + sum[c + k]! * 8) / (a + 8);
  }
}
