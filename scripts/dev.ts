import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const forwarded: string[] = [];
let host = process.env.HOST ?? '127.0.0.1';
let port = process.env.PORT ?? '7100';

for (let index = 0; index < args.length; index += 1) {
  const argument = args[index];
  if (argument === '--host' || argument === '--port') {
    const value = args[index + 1];
    if (!value) throw new Error(`${argument} requires a value`);
    if (argument === '--host') host = value;
    else port = value;
    index += 1;
  } else if (argument.startsWith('--host=')) {
    host = argument.slice('--host='.length);
  } else if (argument.startsWith('--port=')) {
    port = argument.slice('--port='.length);
  } else {
    forwarded.push(argument);
  }
}

const require = createRequire(`${process.cwd()}/package.json`);
const startScript = require.resolve('react-scripts/scripts/start.js');
const child = spawn(process.execPath, [startScript, ...forwarded], {
  env: { ...process.env, HOST: host, PORT: port, BROWSER: process.env.BROWSER ?? 'none' },
  stdio: 'inherit',
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => child.kill(signal));
}

child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
