import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { rms } from '../../support/video.ts';
import { mixdown, onsets } from './util.ts';

const pitchOf = (x: Float32Array, fromMs: number, toMs: number) => { let n = 0; for (let i = fromMs * 48 + 1; i < toMs * 48; i++) if (x[i - 1]! < 0 && x[i]! >= 0) n++; return (n * 1000) / (toMs - fromMs); };

test('各容器的声音起点精确，解码分块处无爆音', async ({ app, page }) => {
  test.setTimeout(180_000);
  await app.newProject();
  const [mp4, mkv, webm, tone] = await app.importFixtures('counter.mp4', 'counter.mkv', 'vp9.webm', 'tone.m4a');
  for (const asset of [mp4, mkv, webm]) {
    const [r] = await app.run(call('add_clip', { assetId: asset! }));
    const [left] = await mixdown(page, { toMs: 3500 });
    const heard = onsets(left);
    expect(heard).toHaveLength(4);
    heard.forEach((t, i) => expect(Math.abs(t - i * 1000), `第 ${i} 秒，实际 ${heard}`).toBeLessThan(4));
    await app.run(call('delete_clips', { clipIds: [r!.clipId as string] }));
  }
  await app.run(call('add_clip', { assetId: tone! }));
  const [x] = await mixdown(page), amplitude = Math.max(...x.slice(4800, 9600));
  // 平滑正弦的二阶差分有上限，任何拼接错位都会超出
  const limit = amplitude * (2 * Math.PI * 440 / 48000) ** 2 * 1.6 + 0.002;
  let worst = 0;
  for (let i = 4801; i < 4900 * 48; i++) worst = Math.max(worst, Math.abs(x[i - 1]! - 2 * x[i]! + x[i + 1]!));
  expect(worst).toBeLessThan(limit);
  expect(pitchOf(x, 100, 4900)).toBeCloseTo(440, 0);
});

test('变速、变调、倒放、淡入淡出、静音、复合片段', async ({ app, page }) => {
  test.setTimeout(180_000);
  await app.newProject();
  const [tone, counter] = await app.importFixtures('tone.m4a', 'counter.mov');
  const [t] = await app.run(call('add_clip', { assetId: tone! })), id = t!.clipId as string;
  await app.run(call('set_speed', { clipIds: [id], rate: 2 }));
  expect(pitchOf((await mixdown(page))[0], 200, 2200) / 440).toBeCloseTo(1, 1);
  await app.run(call('set_speed', { clipIds: [id], preservePitch: false }));
  expect(pitchOf((await mixdown(page))[0], 200, 2200) / 880).toBeCloseTo(1, 2);
  await app.run(call('set_speed', { clipIds: [id], rate: 1, preservePitch: true }), call('set_properties', { clipIds: [id], properties: { 'audio.pitch': 12, 'audio.fadeInMs': 1000, 'audio.fadeOutMs': 1000 } }));
  const [p] = await mixdown(page), flat = rms(p, 48000, 2000, 3000);
  expect(pitchOf(p, 1200, 3800) / 880).toBeCloseTo(1, 1);
  expect(rms(p, 48000, 450, 550) / flat).toBeCloseTo(0.5, 1);
  expect(rms(p, 48000, 4450, 4550) / flat).toBeCloseTo(0.5, 1);
  await app.run(call('delete_clips', { clipIds: [id] }));

  // 倒放：第 k 秒开头 0.1 秒的提示音出现在镜像位置
  const [c] = await app.run(call('add_clip', { assetId: counter! })), clip = c!.clipId as string;
  await app.run(call('set_reversed', { clipIds: [clip], reversed: true }));
  const heard = onsets((await mixdown(page))[0]);
  expect(heard).toHaveLength(4);
  heard.forEach((at, i) => expect(Math.abs(at - (900 + i * 1000)), `${heard}`).toBeLessThan(6));
  // 放进复合片段再倒放、2 倍速：两次倒放抵消
  const [comp] = await app.run(call('create_compound', { clipIds: [clip] }));
  const outer = (await app.draft()).tracks.find((k) => k.main)!.clips[0]!.id;
  expect(comp).toBeTruthy();
  await app.run(call('set_reversed', { clipIds: [outer], reversed: true }), call('set_speed', { clipIds: [outer], rate: 2 }));
  const nested = onsets((await mixdown(page))[0]);
  expect(nested).toHaveLength(4);
  nested.forEach((at, i) => expect(Math.abs(at - i * 500), `${nested}`).toBeLessThan(16));
  await app.run(call('set_properties', { clipIds: [outer], properties: { 'audio.muted': true } }));
  expect((await mixdown(page))[0].every((v) => v === 0)).toBe(true);
});

test('降噪、响度统一、变声、重叠限幅', async ({ app, page }) => {
  test.setTimeout(240_000);
  await app.newProject();
  const [speech, music] = await app.importFixtures('speech-gaps.wav', 'music.mp3');
  const [s] = await app.run(call('add_clip', { assetId: speech! })), id = s!.clipId as string;
  const [plain] = await mixdown(page), gap = rms(plain, 48000, 1700, 2300);
  expect(gap).toBeGreaterThan(0.0003);
  await app.run(call('set_properties', { clipIds: [id], properties: { 'audio.denoise': true } }));
  const [clean] = await mixdown(page);
  expect(clean.length).toBe(plain.length);
  expect(rms(clean, 48000, 1900, 2300)).toBeLessThan(gap / 2);
  await app.run(call('set_properties', { clipIds: [id], properties: { 'audio.denoise': false, 'audio.volume': 0.05, 'audio.normalize': true } }));
  const quiet = rms((await mixdown(page))[0], 48000, 200, 1300);
  expect(quiet).toBeGreaterThan(0);
  await app.run(call('set_properties', { clipIds: [id], properties: { 'audio.volume': 1 } }), call('set_voice_effect', { clipIds: [id], resourceId: 'voice_uncle' }));
  const [low] = await mixdown(page);
  expect(rms(low, 48000, 200, 1300)).toBeGreaterThan(0.02);
  // 三路满音量叠加不削波
  await app.run(call('set_voice_effect', { clipIds: [id], resourceId: null }), ...[0, 1, 2].map(() => call('add_clip', { assetId: music!, atMs: 0, trackId: 'new' })));
  const clips = (await app.draft()).tracks.flatMap((k) => k.clips).map((c) => c.id);
  await app.run(call('set_properties', { clipIds: clips, properties: { 'audio.volume': 6 } }));
  const [loud] = await mixdown(page, { toMs: 6000 });
  const peak = loud.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  expect(peak).toBeGreaterThan(0.8);
  expect(peak).toBeLessThanOrEqual(0.986);
});

test('分析用解码：采样率、单声道与区间', async ({ app, page }) => {
  test.setTimeout(180_000);
  await app.newProject();
  const [speech, still] = await app.importFixtures('speech-gaps.wav', 'photo.jpg');
  const r = await page.evaluate(async ([a, b]) => {
    const { services, draft } = window.opencut, { media } = services(), { assets } = draft();
    const all = (await media.decodeAudio(assets[a!]!, { sampleRate: 16000, mono: true }))!, part = (await media.decodeAudio(assets[a!]!, { sampleRate: 16000, mono: true, fromMs: 1000, toMs: 3000 }))!;
    let differs = 0;
    for (let i = 50; i < part.channels[0]!.length - 50; i++) differs = Math.max(differs, Math.abs(part.channels[0]![i]! - all.channels[0]![i + 16000]!));
    return { rate: all.sampleRate, channels: all.channels.length, length: all.channels[0]!.length, part: part.channels[0]!.length, differs, none: await media.decodeAudio(assets[b!]!) };
  }, [speech, still]);
  expect(r).toMatchObject({ rate: 16000, channels: 1, length: 128000, part: 32000, none: null });
  expect(r.differs).toBeLessThan(0.001);
});
