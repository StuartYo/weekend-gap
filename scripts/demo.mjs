// One command: local chain (starts Sat 21 Nov 2026) + deploy + web app on http://127.0.0.1:5173
import { spawn } from 'node:child_process';
import net from 'node:net';
const sh = process.platform === 'win32';
// Refuse to start if a port is taken (an old demo still running would serve stale contracts).
for (const port of [8545, 5173]) {
  const busy = await new Promise((res) => { const s = net.createServer().once('error', () => res(true)).once('listening', () => s.close(() => res(false))).listen(port, '127.0.0.1'); });
  if (busy) { console.error(`Port ${port} is in use. Stop the process using it (netstat -ano | findstr :${port}) and run again.`); process.exit(1); }
}
const run = (cmd, args, opts = {}) => spawn(cmd, args, { stdio: 'inherit', shell: sh, ...opts });
const node = run('npx', ['hardhat', 'node', '--hostname', '127.0.0.1', '--port', '8545'], { stdio: ['ignore', 'ignore', 'inherit'] });
async function up() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch('http://127.0.0.1:8545', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' });
      if (r.ok) return;
    } catch {}
    await new Promise((s) => setTimeout(s, 500));
  }
  throw new Error('local chain did not start');
}
await up();
await new Promise((res, rej) => run('npx', ['hardhat', 'run', '--network', 'localhost', 'scripts/deploy-local.js']).on('exit', (c) => (c ? rej(new Error('deploy failed')) : res())));
const web = run('npx', ['vite', '--host', '127.0.0.1', '--port', '5173', '--strictPort']);
const stop = () => {
  // shell:true on Windows wraps each child in cmd.exe; kill the whole tree so nothing keeps the ports.
  for (const c of [node, web]) { if (sh) spawn('taskkill', ['/PID', String(c.pid), '/T', '/F']); else c.kill(); }
  setTimeout(() => process.exit(0), 500);
};
process.on('SIGINT', stop); process.on('SIGTERM', stop);
