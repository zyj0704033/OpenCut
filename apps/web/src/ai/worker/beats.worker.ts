/// <reference lib="webworker" />
import { detectBeats } from '../lib/beats.ts';
declare const self: DedicatedWorkerGlobalScope;
self.onmessage = ({ data }: MessageEvent<{ samples: Float32Array; sampleRate: number }>) => self.postMessage(detectBeats(data.samples, data.sampleRate));
