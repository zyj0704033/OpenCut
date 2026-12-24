// 用 ffmpeg 生成测试素材到 tests/fixtures/media（不入库）。已存在且脚本未变时跳过。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '../tests/fixtures/media');
const stamp = join(out, '.stamp');
const version = createHash('sha1').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
if (existsSync(stamp) && readFileSync(stamp, 'utf8') === version && !process.argv.includes('--force')) { console.log('测试素材已是最新'); process.exit(0); }

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');
const ffprobe = require('ffprobe-static').path;
const run = promisify(execFile);
mkdirSync(out, { recursive: true });
const f = (name) => join(out, name);
/** 先写临时文件再改名，多个进程同时运行也不会读到半个文件 */
async function ff(name, args) {
  const tmp = f(`.${process.pid}-${name}`);
  try { await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '2', ...args, tmp], { maxBuffer: 1 << 24 }); } catch (e) { throw new Error(`${name}: ${e.stderr || e.message}`); }
  renameSync(tmp, f(name));
}

/** 每帧可读：大号数字给人看；底部 12 格黑白条码给程序看（第 k 格亮 = 帧号第 k 位为 1）；每整秒前 0.1 秒全画面闪白 */
function counter({ width, height, fps, seconds }) {
  const total = Math.ceil(fps * seconds), h = Math.round(height / 10), y = height - h;
  const time = (n) => { const cs = Math.round((n / fps) * 100); return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`; };
  const file = f(`.${process.pid}-${width}x${height}@${fps}-${seconds}.ass`);
  writeFileSync(file, `[Script Info]\nPlayResX: ${width}\nPlayResY: ${height}\n[V4+ Styles]\nFormat: Name,Fontname,Fontsize,PrimaryColour,OutlineColour,Bold,BorderStyle,Outline,Alignment,MarginV\nStyle: D,Noto Sans CJK SC,${Math.round(Math.min(width, height) / 4)},&H00FFFFFF,&H00000000,1,1,6,5,0\n[Events]\nFormat: Layer,Start,End,Style,Text\n${Array.from({ length: total }, (_, n) => `Dialogue: 0,${time(n)},${time(n + 1)},D,${n}`).join('\n')}\n`);
  const cell = width / 12;
  const bits = Array.from({ length: 12 }, (_, k) => `drawbox=x=${Math.round(k * cell)}:y=${y}:w=${Math.ceil(cell)}:h=${h}:color=white:t=fill:enable='mod(floor(n/${2 ** k}),2)'`);
  return [`ass='${file}'`, `drawbox=x=0:y=0:w=iw:h=${y}:color=white:t=fill:enable='lt(mod(t,1),0.0999)'`, `drawbox=x=0:y=${y}:w=iw:h=${h}:color=black:t=fill`, ...bits].join(',');
}
const beep = (seconds, hz = 1000) => ['-f', 'lavfi', '-i', `aevalsrc='if(lt(mod(t,1),0.1),0.6*sin(2*PI*${hz}*t),0)':s=48000:d=${seconds}`];
const x264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
const aac = ['-c:a', 'aac', '-b:a', '128k'];
const test = (o) => ['-f', 'lavfi', '-i', `testsrc2=s=${o.width}x${o.height}:r=${o.fps}:d=${o.seconds}`];

const wide = { width: 1280, height: 720, fps: 30, seconds: 6 };
const tall = { width: 720, height: 1280, fps: 25, seconds: 4 };
const sixty = { width: 640, height: 360, fps: 60, seconds: 3 };
const long = { width: 640, height: 360, fps: 30, seconds: 60 };
const small = { width: 640, height: 360, fps: 30, seconds: 4 };

// 以大图像素计；成片为其三分之一
const SHAKE = { x: '26*sin(n*0.52)+17*sin(n*1.31+1)+9*sin(n*2.2)', y: '22*sin(n*0.61+2)+15*sin(n*1.47)+8*sin(n*2.4+1)', angle: '0.008*sin(n*0.45)+0.005*sin(n*1.2)' };
const jobs = {
  // 横屏 30fps，含 B 帧，声画同步标记
  'counter.mp4': (n) => ff(n, [...test(wide), ...beep(wide.seconds), '-vf', counter(wide), ...x264, '-g', '60', ...aac, '-shortest', '-movflags', '+faststart']),
  'portrait.mp4': (n) => ff(n, [...test(tall), ...beep(tall.seconds, 700), '-vf', counter(tall), ...x264, ...aac, '-shortest']),
  'sixty.mp4': (n) => ff(n, [...test(sixty), '-vf', counter(sixty), ...x264, '-an']),
  // 一分钟、关键帧间隔 10 秒，用于定位与长素材
  'long-gop.mp4': (n) => ff(n, [...test(long), ...beep(long.seconds), '-vf', counter(long), ...x264, '-g', '300', '-keyint_min', '300', '-sc_threshold', '0', ...aac, '-shortest']),
  // 可变帧率：前 2 秒 30fps，后 2 秒只保留每第 3 帧；条码为原始帧号，因此时间戳恒为 帧号/30
  'vfr.mp4': (n) => ff(n, [...test(small), ...beep(small.seconds), '-vf', `${counter(small)},select='if(lt(n,60),1,not(mod(n,3)))'`, '-fps_mode', 'vfr', ...x264, ...aac, '-shortest']),
  'vp9.webm': (n) => ff(n, [...test(small), ...beep(small.seconds), '-vf', counter(small), '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1M', '-c:a', 'libopus', '-shortest']),
  'counter.mov': (n) => ff(n, [...test(small), ...beep(small.seconds), '-vf', counter(small), ...x264, ...aac, '-shortest']),
  'counter.mkv': (n) => ff(n, [...test(small), ...beep(small.seconds), '-vf', counter(small), ...x264, ...aac, '-shortest']),
  // 绿幕：纯绿背景上移动的橙色圆，边缘有抗锯齿
  'greenscreen.mp4': (n) => ff(n, ['-f', 'lavfi', '-i', 'color=0x00ff00:s=640x360:r=30:d=3', '-f', 'lavfi', '-i', 'color=0xff8020:s=160x160:r=30:d=3', '-filter_complex', "[1]format=yuva444p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='255*clip(76-hypot(X-80,Y-80),0,1)'[c];[0][c]overlay=x='80+t*100':y=100:format=yuv444", ...x264, '-an']),
  // 手持晃动：在大图上按已知轨迹取景（位移、转角），再缩小到成片尺寸，因此有小数像素的运动
  'shaky.mp4': (n) => ff(n, ['-f', 'lavfi', '-i', 'mandelbrot=s=2880x1620:start_scale=0.6:start_x=-0.62:start_y=0.32:maxiter=400:r=1', '-vf',
    `trim=end_frame=1,noise=alls=26:allf=0,gblur=sigma=2.2,loop=-1:size=1:start=0,settb=1/30,setpts=N,fps=30,format=yuv444p,rotate=a='${SHAKE.angle}':ow=iw:oh=ih,crop=w=1920:h=1080:x='480+4*n+${SHAKE.x}':y='270+${SHAKE.y}',scale=640:360:flags=area`, '-frames:v', '90', ...x264, '-crf', '16', '-an']),
  // 跟踪目标：带花纹的方块在横摇的背景上按已知轨迹移动，第 43–50 帧前后被立柱完全挡住。真值见 tests/e2e/render/motion.spec.ts
  'target.mp4': (n) => ff(n, ['-f', 'lavfi', '-i', 'mandelbrot=s=1600x720:start_scale=0.5:start_x=-0.6:start_y=0.3:maxiter=400:r=1', '-f', 'lavfi', '-i', 'testsrc2=s=128x128:r=30:d=3', '-filter_complex',
    "[0]trim=end_frame=1,noise=alls=22:allf=0,gblur=sigma=1.5,loop=-1:size=1:start=0,settb=1/30,setpts=N,fps=30,format=yuv444p,crop=w=640:h=360:x='2*n':y=180[bg];[1]trim=end_frame=1,crop=72:56:20:30,hue=h=40,loop=-1:size=1:start=0,settb=1/30,setpts=N,fps=30,format=yuv444p[box];[bg][box]overlay=x='60+5*n':y='150+round(50*sin(n/10))':eval=frame:format=yuv444,drawbox=x=280:y=0:w=110:h=ih:color=0x506030:t=fill:enable='between(n,41,61)'", '-frames:v', '90', ...x264, '-crf', '16', '-an']),
  'photo.jpg': (n) => ff(n, ['-f', 'lavfi', '-i', 'mandelbrot=s=1600x1067:start_scale=0.4:maxiter=400', '-frames:v', '1', '-q:v', '3', '-update', '1']),
  'square.png': (n) => ff(n, ['-f', 'lavfi', '-i', 'gradients=s=800x800:c0=0xff5a5f:c1=0x2f80ff:x0=0:y0=0:x1=800:y1=800:d=1', '-frames:v', '1', '-update', '1']),
  // 透明背景上的红色圆环
  'alpha.png': (n) => ff(n, ['-f', 'lavfi', '-i', 'color=0xff2040:s=400x400:d=1', '-vf', "format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(between(hypot(X-200,Y-200),90,180),255,0)'", '-frames:v', '1', '-update', '1']),
  'photo.webp': (n) => ff(n, ['-f', 'lavfi', '-i', 'mandelbrot=s=900x1200:start_scale=0.05:maxiter=600', '-frames:v', '1', '-c:v', 'libwebp', '-update', '1']),
  // 1 秒 10 帧循环动图
  'anim.gif': (n) => ff(n, ['-f', 'lavfi', '-i', 'testsrc=s=200x200:r=10:d=1', '-vf', 'split[a][b];[a]palettegen[p];[b][p]paletteuse', '-loop', '0']),
  // 120 BPM 节拍：每 0.5 秒一次短促打击，第 1 拍更重；共 16 秒
  'beat-120bpm.wav': (n) => ff(n, ['-f', 'lavfi', '-i', "aevalsrc='(if(lt(mod(t,2),0.01),1.6,1))*0.5*exp(-30*mod(t,0.5))*sin(2*PI*90*mod(t,0.5))+0.03*sin(2*PI*220*t)|(if(lt(mod(t,2),0.01),1.6,1))*0.5*exp(-30*mod(t,0.5))*sin(2*PI*90*mod(t,0.5))+0.03*sin(2*PI*277*t)':s=44100:d=16"]),
  'music.mp3': (n) => ff(n, ['-f', 'lavfi', '-i', "aevalsrc='0.12*(sin(2*PI*261.6*t)+sin(2*PI*329.6*t)+sin(2*PI*392*t))*(0.7+0.3*sin(2*PI*0.5*t))':s=44100:d=20", '-c:a', 'libmp3lame', '-b:a', '160k']),
  // 类人声：有声 0-1.5、2.5-4、5.2-7 秒，其余为低噪静音
  'speech-gaps.wav': (n) => ff(n, ['-f', 'lavfi', '-i', "aevalsrc='(between(t,0,1.5)+between(t,2.5,4)+between(t,5.2,7))*0.3*(sin(2*PI*140*t)+0.5*sin(2*PI*280*t)+0.3*sin(2*PI*1100*t))*(0.6+0.4*sin(2*PI*4*t))+0.0015*(random(0)*2-1)':s=16000:d=8"]),
  'tone.m4a': (n) => ff(n, ['-f', 'lavfi', '-i', 'sine=f=440:d=5:r=48000', ...aac]),
};
const pool = Object.entries(jobs);
await Promise.all(Array.from({ length: 4 }, async () => { for (let job = pool.shift(); job; job = pool.shift()) await job[1](job[0]); }));

// 横向编码、带 90 度旋转元数据的手机竖拍视频；显示尺寸 360x640，条码在显示画面底部
await ff('.upright.mp4', [...test({ width: 360, height: 640, fps: 30, seconds: 2 }), ...beep(2), '-vf', `${counter({ width: 360, height: 640, fps: 30, seconds: 2 })},transpose=2`, ...x264, ...aac, '-shortest']);
await ff('rotated.mp4', ['-display_rotation', '-90', '-i', f('.upright.mp4'), '-c', 'copy']);

// 暖色 LUT：R 提升、B 降低
const N = 17, rows = [];
for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) rows.push([Math.min(1, (r / (N - 1)) * 1.15), g / (N - 1), (b / (N - 1)) * 0.7].map((v) => v.toFixed(6)).join(' '));
writeFileSync(f('warm.cube'), `TITLE "warm"\nLUT_3D_SIZE ${N}\n${rows.join('\n')}\n`);
writeFileSync(f('broken.mp4'), Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) % 251)));
rmSync(f('.upright.mp4'));
for (const name of (await import('node:fs')).readdirSync(out)) if (name.endsWith('.ass')) rmSync(f(name));

/** 真值表：供测试读取 */
const manifest = {};
for (const name of [...Object.keys(jobs), 'rotated.mp4']) {
  const { stdout } = await run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f(name)]);
  const info = JSON.parse(stdout), video = info.streams.find((s) => s.codec_type === 'video'), audio = info.streams.find((s) => s.codec_type === 'audio');
  const turned = Math.abs(video?.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? 0) % 180 === 90;
  manifest[name] = { durationMs: Math.round(Number(info.format.duration ?? 0) * 1000), width: (turned ? video.height : video?.width) ?? 0, height: (turned ? video.width : video?.height) ?? 0, fps: video ? video.r_frame_rate.split('/').reduce((a, b) => a / b) : 0, frames: Number(video?.nb_frames ?? 0), videoCodec: video?.codec_name ?? null, audioCodec: audio?.codec_name ?? null };
}
writeFileSync(f('manifest.json'), JSON.stringify(manifest, null, 2));
writeFileSync(stamp, version);
console.log(`已生成 ${Object.keys(manifest).length + 2} 个测试素材 → ${out}`);
