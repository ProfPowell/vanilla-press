// Spawns a detached grandchild, prints its pid, then handles SIGTERM per STUBBORN:
//   '0'      exit on the first SIGTERM
//   'second' ignore the first SIGTERM, exit on the second
//   (other)  ignore every SIGTERM
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const mode = process.env.STUBBORN;
let count = 0;
process.on('SIGTERM', () => {
  count += 1;
  console.log(`term ${count}`);
  if (mode === '0' || (mode === 'second' && count >= 2)) process.exit(0);
});
setInterval(() => {}, 1 << 30);

// Handler first, so the pid line below means "ready to be signalled".

const gc = spawn(process.execPath, [fileURLToPath(new URL('./grandchild.mjs', import.meta.url))], {
  detached: true,
  stdio: 'ignore',
});
gc.unref();
console.log(`grandchild ${gc.pid}`);
