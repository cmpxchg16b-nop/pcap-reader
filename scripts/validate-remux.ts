import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FileDataSource, fiveTupleKey } from '../src/analyzers/types';
import { extractMediaSamples } from '../src/media/extract';
import { createFragmentedMp4 } from '../src/media/mp4';
import type { MediaTrackSelection } from '../src/media/types';
import { audioFlow, audioSsrc, videoFlow, videoSsrc } from '../tests/media-fixture-builder';

const root = path.resolve('.verification');
mkdirSync(root, { recursive: true });
const key = (flow: typeof videoFlow) => fiveTupleKey({ protocol: 'UDP', ...flow });
const ssrc = (value: number) => `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;
const video: MediaTrackSelection = { id: 'video', flowKey: key(videoFlow), ssrc: ssrc(videoSsrc), payloadType: 111, kind: 'video', codec: 'H264' };
const audio: MediaTrackSelection = { id: 'audio', flowKey: key(audioFlow), ssrc: ssrc(audioSsrc), payloadType: 8, kind: 'audio', codec: 'PCMA' };
async function main() {
  const mode = process.argv[2] ?? 'video';
  const selections = mode === 'audio' ? [audio] : mode === 'combined' ? [video, audio] : [video];
  const file = path.resolve('tests/fixtures/rtp-remux-h264-pcma.pcap');
  const bytes = readFileSync(file);
  const source = new FileDataSource('validation', path.basename(file), bytes.length, new Date(0).toISOString(), new Date(0).toISOString(), new File([new Uint8Array(bytes)], file));
  const extracted = await extractMediaSamples([source], { tracks: selections, telephoneEvents: [], sourceIds: [source.id] });
  const fragmented = createFragmentedMp4(extracted);
  const output = path.join(root, `fmp4-${mode}.mp4`);
  writeFileSync(output, Buffer.concat([fragmented.initialization, ...fragmented.fragments.map((item) => item.data)].map((item) => Buffer.from(item))));
  console.log(`MIME: ${fragmented.mimeType}`);
  console.log(`Output: ${output}`);
  console.log(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_name,codec_type,width,height,sample_rate,channels,duration', '-of', 'json', output], { encoding: 'utf8' }));
  const decoded = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 'null', '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (decoded.trim()) throw new Error(decoded);
  console.log('Full independent decode: OK');
}
void main();
