import { spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer } from './app.js';

const HELP = `Usage: tern [options]
  --port <n>     Port to listen on (default 7717, or the next free one)
  --data <dir>   Where to keep collections and settings (default ~/.tern)
  --no-open      Do not open the browser`;

export function parseArgs(argv) {
  const opts = { port: 7717, data: process.env.TERN_HOME || path.join(os.homedir(), '.tern'), open: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') opts.port = Number(argv[++i]);
    else if (a === '--data') opts.data = path.resolve(argv[++i] || '');
    else if (a === '--no-open') opts.open = false;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error('Invalid --port');
  return opts;
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => console.log(`Open ${url} in your browser.`));
  child.unref();
}

/** Is a Tern that uses the same data folder already listening on this port? */
function isSameTern(port, id) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/ping', timeout: 800 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try { resolve(JSON.parse(body).id === id); } catch { resolve(false); }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}

export async function main(argv, { assets } = {}) {
  let opts;
  try { opts = parseArgs(argv); } catch (e) {
    console.error(`${e.message}\n${HELP}`);
    process.exit(2);
  }
  if (opts.help) return console.log(HELP);

  const { server, instanceId } = await createServer({ dataDir: opts.data, assets });
  let port = opts.port;
  for (let attempt = 0; ; attempt++) {
    try { port = await listen(server, port); break; } catch (e) {
      if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') throw e;
      if (await isSameTern(port, instanceId)) {
        const url = `http://127.0.0.1:${port}/`;
        console.log(`Tern is already running at ${url}`);
        if (opts.open) openBrowser(url);
        return;
      }
      if (attempt >= 20) throw e;
      port++;
    }
  }
  const url = `http://127.0.0.1:${port}/`;
  console.log(`Tern is running at ${url}\nData folder: ${opts.data}\nPress Ctrl+C to stop.`);
  if (opts.open) openBrowser(url);
}
