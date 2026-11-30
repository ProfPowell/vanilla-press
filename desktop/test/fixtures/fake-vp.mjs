// Stands in for `vp app`: serves /api/health, prints the ready line, stays up until SIGTERM.
import http from 'node:http';

if (process.env.FAKE_EXIT === '1') {
  console.error('SyntaxError: boom');
  process.exit(1);
}

const i = process.argv.indexOf('--port');
const port = i === -1 ? 0 : Number(process.argv[i + 1]);

const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/health') {
    res.end(JSON.stringify(process.env.FAKE_HEALTH === 'other' ? {} : { app: 'vanilla-press', version: 'fake' }));
  } else if (req.url === '/env') {
    res.end(JSON.stringify({ VP_NO_OPEN: process.env.VP_NO_OPEN ?? null }));
  } else {
    res.statusCode = 404;
    res.end('{}');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Vanilla Press is running at http://127.0.0.1:${server.address().port}`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
