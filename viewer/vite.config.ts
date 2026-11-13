import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, openSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const ROOT = join(import.meta.dirname, '..');
const TRACE_DIR = join(ROOT, 'work/traces');
const SPEECH_LOG = join(ROOT, 'work/stt.log');
/** After a crash, or while another copy holds the port, try again this often. */
const SPEECH_RESTART_MS = 5_000;

const readJson = (req: IncomingMessage) => new Promise<unknown>((resolve, reject) => {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (error) { reject(error); }
  });
  req.on('error', reject);
});

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

/** Dev only: the in-page agent's trace lines go to work/traces, next to the bridge's. */
function agentDevServer(openaiKey: string): Plugin {
  return {
    name: 'tako-agent-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url === '/api/openai-status') return send(res, 200, { available: !!openaiKey });
        if (req.url?.startsWith('/api/openai/') && !openaiKey) {
          return send(res, 500, { error: { message: 'Set OPENAI_API_KEY in the repository .env and restart the viewer' } });
        }
        if (req.method !== 'POST' || !req.url?.startsWith('/__dev/')) return next();
        try {
          const body = await readJson(req) as Record<string, unknown>;
          if (req.url === '/__dev/trace') {
            const session = String(body.session);
            if (!/^[\w-]+$/.test(session)) return send(res, 400, { error: 'bad session' });
            mkdirSync(TRACE_DIR, { recursive: true });
            appendFileSync(join(TRACE_DIR, `${session}.jsonl`), `${String(body.line)}\n`);
            return send(res, 200, {});
          }
          return next();
        } catch (error) {
          return send(res, 400, { error: String(error) });
        }
      });
    },
  };
}

/**
 * Dev only: runs the speech service (stt/server.mjs) for as long as this server runs, restarting it if it stops,
 * so voice works with whatever started Vite. nginx and the stt container do this in production.
 */
function speechService(key: string): Plugin {
  return {
    name: 'tako-speech-dev',
    apply: 'serve',
    configureServer(server) {
      if (!key) {
        server.config.logger.warn('No ELEVENLABS_API_KEY in .env: voice requests will fail.');
        return;
      }
      let child: ChildProcess | null = null;
      let closed = false;
      const start = () => {
        if (closed) return;
        mkdirSync(join(ROOT, 'work'), { recursive: true });
        const log = openSync(SPEECH_LOG, 'a');
        child = spawn(process.execPath, [join(ROOT, 'stt/server.mjs')], {
          env: { ...process.env, ELEVENLABS_API_KEY: key }, stdio: ['ignore', log, log],
        });
        child.on('exit', () => {
          child = null;
          if (!closed) setTimeout(start, SPEECH_RESTART_MS);
        });
      };
      start();
      server.httpServer?.on('close', () => {
        closed = true;
        child?.kill();
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // The repository's .env; the key stays in this proxy and never reaches the page.
  const env = loadEnv(mode, ROOT, '');
  const openaiKey = env.OPENAI_API_KEY ?? '';
  return {
    optimizeDeps: { exclude: ['web-ifc'] },
    server: {
      proxy: {
        // Run by the speechService plugin below; nginx does this job in production.
        // changeOrigin off: the speech service compares Host with Origin.
        '/api/transcribe': { target: 'http://127.0.0.1:8787', changeOrigin: false },
        // Dev stand-in for a key-holding proxy: the page sends a placeholder key, replaced here.
        '/api/openai': {
          target: 'https://api.openai.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/openai/, ''),
          configure: (proxy) => proxy.on('proxyReq', (request) => {
            request.setHeader('authorization', `Bearer ${openaiKey}`);
            request.removeHeader('origin');
            request.removeHeader('cookie');
          }),
        },
      },
    },
    plugins: [
      agentDevServer(openaiKey),
      speechService(env.ELEVENLABS_API_KEY ?? ''),
      // WebXR needs a secure context; a headset on the LAN cannot use localhost's exemption.
      ...(process.env.TAKO_HTTPS ? [basicSsl()] : []),
    ],
  };
});
