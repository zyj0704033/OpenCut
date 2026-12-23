// 从 npm 字体包整理出 public/content/fonts：只保留 woff2、分片范围和许可证。
// 用法：node import-fonts.mjs <装有字体包的 node_modules 目录>
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const modules = process.argv[2];
if (!modules) throw new Error('请给出 node_modules 目录');
const target = join(import.meta.dirname, '../../../public/content/fonts');
/** 目录名: 样式表（相对 node_modules） */
const fonts = {
  'noto-sans-sc': '@fontsource-variable/noto-sans-sc/index.css',
  'noto-serif-sc': '@fontsource-variable/noto-serif-sc/index.css',
  'smiley-sans': '@fontsource/smiley-sans/index.css',
  'zcool-kuaile': '@fontsource/zcool-kuaile/400.css',
  'zcool-huangyou': '@fontsource/zcool-qingke-huangyou/400.css',
  'zcool-xiaowei': '@fontsource/zcool-xiaowei/400.css',
  'ma-shan-zheng': '@fontsource/ma-shan-zheng/400.css',
  'zhi-mang-xing': '@fontsource/zhi-mang-xing/400.css',
  'long-cang': '@fontsource/long-cang/400.css',
  'liu-jian-mao-cao': '@fontsource/liu-jian-mao-cao/400.css',
  'wdxl-lubrifont': '@fontsource/wdxl-lubrifont-sc/400.css',
  'lxgw-wenkai': 'lxgw-wenkai-webfont/lxgwwenkai-regular.css',
  'fusion-pixel': '@fontsource/fusion-pixel-12px-proportional-sc/400.css',
  ...Object.fromEntries(['oswald', 'montserrat', 'playfair-display', 'dancing-script', 'caveat', 'orbitron', 'fredoka', 'cinzel'].map((n) => [n, `@fontsource-variable/${n}/index.css`])),
  ...Object.fromEntries(['bebas-neue', 'anton', 'lobster', 'pacifico', 'great-vibes', 'righteous', 'bangers', 'permanent-marker', 'press-start-2p', 'monoton', 'abril-fatface', 'bungee',
    'special-elite', 'luckiest-guy', 'alfa-slab-one', 'shrikhand', 'rubik-mono-one', 'black-ops-one', 'creepster', 'audiowide', 'archivo-black', 'space-mono'].map((n) => [n, `@fontsource/${n}/400.css`])),
};
// 拉丁字体只收拉丁字母，减小体积
const SKIP = /cyrillic|greek|vietnamese|devanagari|hebrew|math|symbols/;

// 该 npm 包的 OFL.txt 漏掉了上游的版权声明（https://github.com/lxgw/LxgwWenKai/blob/main/OFL.txt），在此补全
const LXGW = `Copyright 2021-2026 LXGW (https://github.com/lxgw/LxgwWenKai), with Reserved Font Name '霞鹜', '霞鶩', '落霞孤鹜', '落霞孤鶩' and 'LXGW'. [ADDITIONAL PERMISSION] The Reserved Font Names '霞鹜', '霞鶩', '落霞孤鹜', '落霞孤鶩' and 'LXGW' may continue to be used in Modified Versions recompiled from the Original Version, without modifications to the font source code; or in Modified Versions subsetted or converted to other formats (e.g., WOFF/WOFF2) solely for web font delivery, provided such Modified Versions are not made available as installable desktop fonts (e.g., on mainstream platforms like Google Fonts, or third-party non-commercial platforms recognized by the author @lxgw; other web font platforms please contact the author @lxgw for confirmation).
Copyright 2020 The Klee Project Authors (https://github.com/fontworks-fonts/Klee)

`;

rmSync(target, { recursive: true, force: true });
for (const [slug, css] of Object.entries(fonts)) {
  const from = join(modules, dirname(css)), to = join(target, slug);
  mkdirSync(to, { recursive: true });
  const faces = [];
  for (const [, block] of readFileSync(join(modules, css), 'utf8').matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const file = /url\(['"]?\.\/(files\/[^'")]+\.woff2)/.exec(block)?.[1];
    if (!file || SKIP.test(file)) continue;
    const short = `${faces.length}.woff2`;
    copyFileSync(join(from, file), join(to, short));
    const range = /unicode-range:\s*([^;}]+)/.exec(block)?.[1]?.replace(/\s+/g, ''), weight = /font-weight:\s*([\d ]+)/.exec(block)?.[1]?.trim();
    faces.push({ file: short, ...(range ? { range } : {}), weight: weight ?? '400' });
  }
  if (!faces.length) throw new Error(`${slug} 没有字体文件`);
  writeFileSync(join(to, 'faces.json'), JSON.stringify(faces));
  if (slug === 'lxgw-wenkai') writeFileSync(join(to, 'LICENSE.txt'), LXGW + readFileSync(join(from, 'OFL.txt'), 'utf8'));
  else copyFileSync(join(from, 'LICENSE'), join(to, 'LICENSE.txt'));
  console.log(slug, faces.length, basename(css));
}
