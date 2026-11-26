import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import { extractMediaSamples } from '../src/media/extract';
import { createMediaExport } from '../src/media/exporters';
import type { MediaTrackSelection } from '../src/media/types';
import type { MediaExportRequestOptions } from '../src/workers/media-worker-protocol';
import { audioFlow, audioSsrc, opusFlow, opusSsrc, pcmuFlow, pcmuSsrc, videoFlow, videoSsrc } from '../tests/media-fixture-builder';

const key = (flow: typeof videoFlow) => fiveTupleKey({ protocol: 'UDP', ...flow });
const ssrc = (value: number) => `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;
const video: MediaTrackSelection = { id: 'video', flowKey: key(videoFlow), ssrc: ssrc(videoSsrc), payloadType: 111, kind: 'video', codec: 'H264' };
const pcma: MediaTrackSelection = { id: 'pcma', flowKey: key(audioFlow), ssrc: ssrc(audioSsrc), payloadType: 8, kind: 'audio', codec: 'PCMA' };
const pcmu: MediaTrackSelection = { id: 'pcmu', flowKey: key(pcmuFlow), ssrc: ssrc(pcmuSsrc), payloadType: 0, kind: 'audio', codec: 'PCMU' };
const opus: MediaTrackSelection = { id: 'opus', flowKey: key(opusFlow), ssrc: ssrc(opusSsrc), payloadType: 111, kind: 'audio', codec: 'OPUS' };

async function run(mode: string) {
  const container = mode.split('-')[0] as MediaExportRequestOptions['container'];
  const content = mode.includes('video') ? 'video' : 'audio';
  const audioCodec = mode.includes('pcmu') ? 'pcmu' : mode.includes('opus') ? 'opus' : 'pcma';
  const options: MediaExportRequestOptions = { container, mode: content, fileStem: mode };
  const tracks = content === 'video'
    ? mode.includes('only') ? [video] : [video, audioCodec === 'pcmu' ? pcmu : audioCodec === 'opus' ? opus : pcma]
    : [audioCodec === 'pcmu' ? pcmu : audioCodec === 'opus' ? opus : pcma];
  const fixtureNames = mode === 'wav-dtmf' ? ['rtp-telephone-event.pcap']
    : content === 'video' && audioCodec === 'pcmu' ? ['rtp-remux-h264-pcma.pcap', 'rtp-remux-pcmu.pcap']
      : content === 'video' && audioCodec === 'opus' ? ['rtp-remux-h264-pcma.pcap', 'rtp-opus.pcap']
        : audioCodec === 'pcmu' ? ['rtp-remux-pcmu.pcap'] : audioCodec === 'opus' ? ['rtp-opus.pcap'] : ['rtp-remux-h264-pcma.pcap'];
  const sources = fixtureNames.map((fixture, index) => {
    const bytes = readFileSync(path.resolve('tests/fixtures', fixture));
    return new FileDataSource(`validation-${index}`, fixture, bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], fixture));
  });
  const extraction = await extractMediaSamples(sources, {
    tracks,
    telephoneEvents: mode === 'wav-dtmf' ? [{ flowKey: key(audioFlow), ssrc: ssrc(audioSsrc), payloadType: 101 }] : [],
    sourceIds: sources.map((source) => source.id),
  });
  const output = createMediaExport(extraction, options);
  const target = path.resolve('.verification', output.fileName);
  writeFileSync(target, Buffer.concat(output.chunks.map((chunk) => Buffer.from(chunk))));
  console.log(`${mode}: ${target} · ${output.trackList.join(' + ')} · ${output.byteLength} bytes`);
  console.log(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,codec_type,width,height,sample_rate,channels,duration', '-of', 'json', target], { encoding: 'utf8' }));
  const result = execFileSync('ffmpeg', ['-v', 'error', '-i', target, '-f', 'null', '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.trim()) throw new Error(result);
  console.log(`${mode}: full decode OK`);
}
async function main() {
  const defaults = ['mp4-video', 'mp4-video-only', 'mp4-video-pcmu', 'mkv-video', 'mkv-video-only', 'mkv-video-pcmu', 'mkv-video-opus', 'wav-pcma', 'wav-pcmu', 'wav-dtmf', 'mp4-pcma', 'mp4-pcmu', 'mkv-pcma', 'mkv-pcmu', 'mkv-opus', 'ogg-opus'];
  for (const mode of process.argv.slice(2).length ? process.argv.slice(2) : defaults) await run(mode);
}
void main();
