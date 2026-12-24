import { catalog, type Asset, type Draft } from '@opencut/core';
import type { AssetFiles } from '@/contracts';

/** 字体文件目录与字重。catalog 里的每个内置字体都要在此登记 */
export const FONT_FILES: Record<string, { slug: string; family: string; weight: number; bold: number }> = {};
const add = (id: string, slug: string, family: string, weight = 400, bold = 700) => { FONT_FILES[`font_${id}`] = { slug, family: `OC ${family}`, weight, bold }; };
add('sans', 'noto-sans-sc', 'Noto Sans SC'); add('sans_black', 'noto-sans-sc', 'Noto Sans SC', 900, 900);
add('serif', 'noto-serif-sc', 'Noto Serif SC', 500, 800); add('serif_black', 'noto-serif-sc', 'Noto Serif SC', 900, 900);
add('smiley', 'smiley-sans', 'Smiley Sans'); add('kuaile', 'zcool-kuaile', 'ZCOOL KuaiLe'); add('huangyou', 'zcool-huangyou', 'ZCOOL Huangyou');
add('xiaowei', 'zcool-xiaowei', 'ZCOOL XiaoWei'); add('mashan', 'ma-shan-zheng', 'Ma Shan Zheng'); add('zhimang', 'zhi-mang-xing', 'Zhi Mang Xing');
add('longcang', 'long-cang', 'Long Cang'); add('maocao', 'liu-jian-mao-cao', 'Liu Jian Mao Cao'); add('lubrifont', 'wdxl-lubrifont', 'WDXL Lubrifont');
add('wenkai', 'lxgw-wenkai', 'LXGW WenKai'); add('pixel', 'fusion-pixel', 'Fusion Pixel');
add('bebas', 'bebas-neue', 'Bebas Neue'); add('anton', 'anton', 'Anton'); add('oswald', 'oswald', 'Oswald', 500, 700); add('montserrat', 'montserrat', 'Montserrat', 600, 900);
add('archivo', 'archivo-black', 'Archivo Black'); add('playfair', 'playfair-display', 'Playfair Display', 500, 800); add('abril', 'abril-fatface', 'Abril Fatface');
add('cinzel', 'cinzel', 'Cinzel', 600, 900); add('alfa', 'alfa-slab-one', 'Alfa Slab One'); add('righteous', 'righteous', 'Righteous'); add('bungee', 'bungee', 'Bungee');
add('luckiest', 'luckiest-guy', 'Luckiest Guy'); add('bangers', 'bangers', 'Bangers'); add('fredoka', 'fredoka', 'Fredoka', 600, 700); add('rubik_mono', 'rubik-mono-one', 'Rubik Mono One');
add('monoton', 'monoton', 'Monoton'); add('lobster', 'lobster', 'Lobster'); add('pacifico', 'pacifico', 'Pacifico'); add('shrikhand', 'shrikhand', 'Shrikhand');
add('dancing', 'dancing-script', 'Dancing Script', 600, 700); add('great_vibes', 'great-vibes', 'Great Vibes'); add('caveat', 'caveat', 'Caveat', 500, 700); add('marker', 'permanent-marker', 'Permanent Marker');
add('orbitron', 'orbitron', 'Orbitron', 600, 900); add('audiowide', 'audiowide', 'Audiowide'); add('press_start', 'press-start-2p', 'Press Start 2P'); add('black_ops', 'black-ops-one', 'Black Ops One');
add('special_elite', 'special-elite', 'Special Elite'); add('space_mono', 'space-mono', 'Space Mono'); add('creepster', 'creepster', 'Creepster');

const DEFAULT = 'font_sans';
/**
 * Worker 里的 canvas 按 font 字符串缓存所选的字体：某个字符串第一次用到时还没载入的字体文件，之后载入了也不会再用。
 * 因此每载入一个文件就换一个写法（末尾加一个不存在的字体名），让后来的排版重新选字体。界面线程没有这个问题。
 */
const inWorker = typeof document === 'undefined';
let loadedFaces = 0;
export const fontEpoch = (): string => (inWorker && loadedFaces ? `,"OC ${loadedFaces}"` : '');
/** 导入的字体按文件内容命名：不同草稿里的 asset_2 不是同一个字体 */
const userFamily = (asset: Asset): string => `OC ${(asset.source.kind === 'file' ? asset.source.key : JSON.stringify(asset.source)).replace(/[^\w.-]/g, '_')}`;
const BASE = `${import.meta.env?.BASE_URL ?? '/'}content/fonts/`;
const isEmoji = /\p{Extended_Pictographic}/u;

interface Slice { ranges: [number, number][] | null; face: FontFace; state: 'idle' | 'loading' | 'done'; pending: Promise<void> | null }
interface Family { slices: Slice[] | null; pending: Promise<void>; /** 文件丢失，重新导入后再试 */ missing?: string }

function parseRanges(text: string): [number, number][] {
  return text.split(',').map((part) => { const [a, b] = part.replace(/^U\+/i, '').split('-'); return [parseInt(a!, 16), parseInt(b ?? a!, 16)]; });
}
const covers = (s: Slice, code: number) => !s.ranges || s.ranges.some(([a, b]) => code >= a && code <= b);

export interface FontUse { fontId: string; text: string }
export interface FontNames { css(fontId: string, bold: boolean, italic: boolean, px: number): string }

/** 浏览器能否读懂这个字体文件。扩展名对但内容损坏的，导入前就告诉用户 */
export async function isFontReadable(file: Blob): Promise<boolean> {
  try { await new FontFace('OC probe', await file.arrayBuffer()).load(); return true; } catch { return false; }
}

/** 字体按需加载：内置字体切成小片，只取用到的字所在的片；用户导入的字体整份加载。 */
export class FontLibrary {
  private readonly families = new Map<string, Family>();
  private readonly files: AssetFiles | null;
  /** 丢失的字体找回后加一，此前的排版随之作废 */
  version = 0;
  constructor(files: AssetFiles | null) {
    this.files = files;
    files?.onAdded?.((added) => {
      for (const [key, f] of this.families) if (f.missing === added) { this.families.delete(key); this.version++; this.announce(); }
    });
  }
  /** 由文件内容直接建立的字体，浏览器不会发出加载完成事件，补发一次让选框等按新字宽重算 */
  private announce(): void { this.set.dispatchEvent?.(new Event('loadingdone')); }

  private get set(): FontFaceSet { return (globalThis as unknown as { fonts?: FontFaceSet }).fonts ?? document.fonts; }

  /** canvas 的 font 字符串 */
  css(fontId: string, bold: boolean, italic: boolean, px: number, draft: Draft | null = null): string {
    const file = FONT_FILES[fontId], asset = file ? undefined : draft?.assets[fontId];
    const family = `${catalog.getOf('font', fontId)?.family ?? `${asset ? `"${userFamily(asset)}",` : ''}${catalog.getOf('font', DEFAULT)!.family}`}${fontEpoch()}`;
    return `${italic ? 'italic ' : ''}${file ? (bold ? file.bold : file.weight) : bold ? 700 : 400} ${Math.round(px * 1000) / 1000}px ${family}`;
  }

  private family(fontId: string, draft: Draft | null): Family | null {
    const file = FONT_FILES[fontId];
    const asset = file ? undefined : draft?.assets[fontId];
    if (!file && asset?.type !== 'font') return null;
    const key = file ? file.slug : userFamily(asset!);
    const known = this.families.get(key);
    if (known) return known;
    const entry: Family = { slices: null, pending: Promise.resolve() };
    const install = (slices: Slice[]) => { for (const s of slices) this.set.add(s.face); entry.slices = slices; };
    entry.pending = (file ? fetch(`${BASE}${file.slug}/faces.json`).then(async (r) => {
      if (!r.ok) throw new Error(`字体 ${file.slug} 读取失败`);
      const faces = (await r.json()) as { file: string; range?: string; weight: string }[];
      install(faces.map((f) => ({
        ranges: f.range ? parseRanges(f.range) : null, state: 'idle' as const, pending: null,
        face: new FontFace(file.family, `url(${BASE}${file.slug}/${f.file}) format("woff2")`, { weight: f.weight, ...(f.range ? { unicodeRange: f.range } : {}) }),
      })));
    }) : (async () => {
      const blob = await this.files?.get(asset!);
      if (!blob) { if (asset!.source.kind === 'file') entry.missing = asset!.source.key; throw new Error(`字体文件 ${asset!.name} 丢失`); }
      install([{ ranges: null, state: 'idle', pending: null, face: new FontFace(userFamily(asset!), await blob.arrayBuffer()) }]);
    })()).catch((error: unknown) => { console.warn(error); entry.slices = []; });
    this.families.set(key, entry);
    return entry;
  }

  /** 缺字由思源黑体补上，因此两者都要就绪 */
  private plan(use: FontUse): FontUse[] {
    const file = FONT_FILES[use.fontId];
    if (file?.slug === 'noto-sans-sc') return [use];
    const rest = [...use.text].filter((c) => c.charCodeAt(0) > 127).join('');
    return rest ? [use, { fontId: DEFAULT, text: rest }] : [use];
  }
  private needed(slices: readonly Slice[], text: string): Slice[] {
    const out = new Set<Slice>();
    for (const ch of new Set(text)) { if (isEmoji.test(ch)) continue; const code = ch.codePointAt(0)!; for (const s of slices) if (covers(s, code)) out.add(s); }
    return [...out];
  }

  /** 某个草稿里的字体名写法，供排版使用 */
  of(draft: Draft | null): FontNames { return { css: (id, bold, italic, px) => this.css(id, bold, italic, px, draft) }; }
  /** 用到的导入字体各是哪个文件，作为排版缓存的一部分 */
  identity(uses: readonly FontUse[], draft: Draft | null): string { return uses.map(({ fontId }) => { const a = FONT_FILES[fontId] ? undefined : draft?.assets[fontId]; return a ? userFamily(a) : ''; }).filter(Boolean).join(); }

  /** 是否已可直接绘制；加载失败视为就绪（用后备字体） */
  ready(uses: readonly FontUse[], draft: Draft | null): boolean {
    return uses.every((u) => this.plan(u).every(({ fontId, text }) => {
      const family = this.family(fontId, draft);
      return !family || (family.slices !== null && this.needed(family.slices, text).every((s) => s.state === 'done'));
    }));
  }
  async load(uses: readonly FontUse[], draft: Draft | null): Promise<void> {
    await Promise.all(uses.flatMap((u) => this.plan(u)).map(async ({ fontId, text }) => {
      const family = this.family(fontId, draft);
      if (!family) return;
      await family.pending;
      await Promise.all(this.needed(family.slices ?? [], text).map((s) => (s.pending ??= (s.state = 'loading', s.face.load().then(() => undefined, (error: unknown) => { console.warn('字体加载失败', error); })
        .then(() => { s.state = 'done'; loadedFaces++; if (!FONT_FILES[fontId]) this.announce(); })))));
    }));
  }
}
