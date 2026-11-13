import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, openSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const ROOT = join(import.meta.dirname, '..');
const TRACE_DIR = join(ROOT, 'work/traces');
const API_LOG = join(ROOT, 'work/api.log');
/** After a crash, or while another copy holds the port, try again this often. */
const API_RESTART_MS = 5_000;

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
function agentDevServer(): Plugin {
  return {
    name: 'tako-agent-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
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
 * Dev only: runs the API service (api/server.mjs: login, OpenAI and speech proxies) for as long as this server runs,
 * restarting it if it stops. nginx and the api container do this in production.
 */
function apiService(env: Record<string, string>): Plugin {
  return {
    name: 'tako-api-dev',
    apply: 'serve',
    configureServer(server) {
      if (!env.TAKO_PASSWORD) {
        server.config.logger.warn('No TAKO_PASSWORD in .env: the page cannot log in, so agent and voice are off.');
        return;
      }
      if (!env.OPENAI_API_KEY) server.config.logger.warn('No OPENAI_API_KEY in .env: the OpenAI agent is unavailable.');
      if (!env.ELEVENLABS_API_KEY) server.config.logger.warn('No ELEVENLABS_API_KEY in .env: voice requests will fail.');
      let child: ChildProcess | null = null;
      let closed = false;
      const start = () => {
        if (closed) return;
        mkdirSync(join(ROOT, 'work'), { recursive: true });
        const log = openSync(API_LOG, 'a');
        child = spawn(process.execPath, [join(ROOT, 'api/server.mjs')], {
          env: {
            ...process.env,
            TAKO_PASSWORD: env.TAKO_PASSWORD,
            OPENAI_API_KEY: env.OPENAI_API_KEY ?? '',
            ELEVENLABS_API_KEY: env.ELEVENLABS_API_KEY ?? '',
          },
          stdio: ['ignore', log, log],
        });
        child.on('exit', () => {
          child = null;
          if (!closed) setTimeout(start, API_RESTART_MS);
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
  // The repository's .env; its secrets go only to the API service, never to the page.
  const env = loadEnv(mode, ROOT, '');
  return {
    optimizeDeps: { exclude: ['web-ifc'] },
    server: {
      proxy: {
        // Run by the apiService plugin below; nginx does this job in production.
        '/api': { target: 'http://127.0.0.1:8787' },
      },
    },
    plugins: [
      agentDevServer(),
      apiService(env),
      // WebXR needs a secure context; a headset on the LAN cannot use localhost's exemption.
      ...(process.env.TAKO_HTTPS ? [basicSsl()] : []),
    ],
  };
});
