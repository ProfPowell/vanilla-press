import { createWriteStream, mkdirSync, renameSync, statSync, openSync, readSync, closeSync, fstatSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Opens (rotating if needed) an append-only log. mkdir/rename can throw synchronously.
 * Later write failures are swallowed: logging must never crash the shell.
 */
export function openLog(path, { maxBytes = 5 * 1024 * 1024 } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  let size = 0;
  try { size = statSync(path).size; } catch { /* new file */ }
  if (size >= maxBytes) renameSync(path, path + '.1');
  const stream = createWriteStream(path, { flags: 'a' });
  stream.on('error', () => {});
  return { stream, path };
}

// The last n lines of a file, reading only its tail. '' when unreadable.
export function tailLines(path, n = 40) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const { size } = fstatSync(fd);
    const len = Math.min(size, 256 * 1024);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    if (len < size) lines.shift(); // first line may be cut
    return lines.slice(-n).join('\n');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* ignore */ }
  }
}
