import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve('.tmp-media-fixture-source');
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const run = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
run(['-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=5:duration=2', '-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-bf', '0', '-x264-params', 'keyint=5:min-keyint=5:scenecut=0', '-f', 'h264', path.join(root, 'video.h264')]);
run(['-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=8000:duration=2', '-c:a', 'pcm_alaw', '-f', 'alaw', path.join(root, 'audio.alaw')]);
run(['-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=8000:duration=2', '-c:a', 'pcm_mulaw', '-f', 'mulaw', path.join(root, 'audio.mulaw')]);
run(['-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=0.5', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', path.join(root, 'audio.opus.ogg')]);

function annexBNals(bytes) {
  const starts = [];
  for (let index = 0; index + 3 < bytes.length; index += 1) {
    if (bytes[index] === 0 && bytes[index + 1] === 0 && bytes[index + 2] === 0 && bytes[index + 3] === 1) {
      starts.push({ offset: index, length: 4 });
      index += 1; // Do not also recognize the overlapping three-byte prefix at index + 1.
    } else if (bytes[index] === 0 && bytes[index + 1] === 0 && bytes[index + 2] === 1) {
      starts.push({ offset: index, length: 3 });
    }
  }
  return starts.map((start, index) => {
    const from = start.offset + start.length;
    const to = starts[index + 1]?.offset ?? bytes.length;
    return Buffer.from(bytes.subarray(from, to)).toString('base64');
  });
}
function oggPackets(bytes) {
  const packets = [];
  let current = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (bytes.toString('ascii', offset, offset + 4) !== 'OggS') throw new Error('Invalid Ogg capture pattern.');
    const segments = bytes[offset + 26];
    const tableOffset = offset + 27;
    const dataOffset = tableOffset + segments;
    let cursor = dataOffset;
    for (let index = 0; index < segments; index += 1) {
      const length = bytes[tableOffset + index];
      current.push(bytes.subarray(cursor, cursor + length));
      cursor += length;
      if (length < 255) {
        packets.push(Buffer.concat(current).toString('base64'));
        current = [];
      }
    }
    offset = cursor;
  }
  return packets.filter((packet) => !Buffer.from(packet, 'base64').toString('ascii').startsWith('OpusHead') && !Buffer.from(packet, 'base64').toString('ascii').startsWith('OpusTags'));
}
const output = {
  source: 'FFmpeg development-time generated testsrc2 baseline H.264 without B-frames; sine PCMA/PCMU; native sine Opus. Compressed source bytes are embedded unchanged in RTP fixtures.',
  h264Nals: annexBNals(readFileSync(path.join(root, 'video.h264'))),
  pcma: readFileSync(path.join(root, 'audio.alaw')).toString('base64'),
  pcmu: readFileSync(path.join(root, 'audio.mulaw')).toString('base64'),
  opusPackets: oggPackets(readFileSync(path.join(root, 'audio.opus.ogg'))),
};
writeFileSync('tests/media-fixture-data.json', `${JSON.stringify(output, null, 2)}\n`);
rmSync(root, { recursive: true, force: true });
console.log(`H.264 NALs: ${output.h264Nals.length}; Opus packets: ${output.opusPackets.length}`);
