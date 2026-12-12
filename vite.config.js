import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Dev-only endpoint: POST /__demo/reset rewinds the local chain to the post-deploy snapshot.
// The server keeps the current snapshot id, so every browser tab can reset.
function demoReset() {
  let snap = null;
  const rpc = async (method, params = []) => {
    const r = await fetch('http://127.0.0.1:8545', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return (await r.json()).result;
  };
  return {
    name: 'demo-reset',
    configureServer(server) {
      server.middlewares.use('/__demo/reset', async (req, res) => {
        try {
          snap ??= JSON.parse(readFileSync('web/src/data/deployment.json', 'utf8')).snapshot;
          const ok = await rpc('evm_revert', [snap]);
          snap = await rpc('evm_snapshot');
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok }));
        } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ ok: false, error: String(e) })); }
      });
    },
  };
}

// `vite build --mode live` builds the public Base Sepolia page (GitHub Pages subpath, so relative asset paths).
// `@deployment` points at the local Hardhat deployment or at the tracked Base Sepolia addresses.
export default ({ mode }) => {
  const live = mode === 'live';
  const deployment = fileURLToPath(new URL(live ? './web/src/data/sepolia.json' : './web/src/data/deployment.json', import.meta.url));
  return {
    root: 'web', base: live ? './' : '/', plugins: live ? [] : [demoReset()], resolve: { alias: { '@deployment': deployment } },
    server: { host: '127.0.0.1', port: 5173 }, build: { outDir: '../dist', emptyOutDir: true },
  };
};
