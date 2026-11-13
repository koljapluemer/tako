// tako's only server code: a shared-password gate in front of the paid APIs. It holds the OpenAI and
// ElevenLabs keys so browsers never see them, and forwards only what the page needs.
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 8787);
const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // about two minutes of Opus; hold-to-talk clips are seconds long
const MAX_AGENT_BYTES = 8 * 1024 * 1024; // one agent turn: instructions, tools, history and capped tool outputs
const MAX_LOGIN_BYTES = 4 * 1024;
const MAX_PER_ADDRESS_PER_HOUR = Number(process.env.STT_MAX_PER_ADDRESS_PER_HOUR ?? 60);
const MAX_PER_DAY = Number(process.env.STT_MAX_PER_DAY ?? 500);
const MAX_FAILED_LOGINS_PER_HOUR = 10;
const OPENAI_TIMEOUT_MS = 5 * 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SESSION_MS = 180 * DAY;
const COOKIE = 'tako_session';

/** A secret from NAME_FILE (a Docker secret) or NAME; empty if neither is set. */
function secret(name) {
  const file = process.env[`${name}_FILE`];
  return (file ? readFileSync(file, 'utf8') : process.env[name] ?? '').trim();
}

const password = secret('TAKO_PASSWORD');
if (!password) throw new Error('set TAKO_PASSWORD_FILE or TAKO_PASSWORD');
const openaiKey = secret('OPENAI_API_KEY');
const elevenlabsKey = secret('ELEVENLABS_API_KEY');

// --- usage limits --------------------------------------------------------------
/** Counts events per key in fixed windows; `take` says whether one more is allowed and counts it. */
function counter(windowMs, max) {
  const windows = new Map();
  const current = (key) => {
    const now = Date.now();
    for (const [k, entry] of windows) if (now - entry.start > windowMs) windows.delete(k);
    return windows.get(key) ?? { start: now, count: 0 };
  };
  return {
    full: (key) => current(key).count >= max,
    take(key) {
      const entry = current(key);
      if (entry.count >= max) return false;
      entry.count += 1;
      windows.set(key, entry);
      return true;
    },
  };
}

const speechPerAddress = counter(HOUR, MAX_PER_ADDRESS_PER_HOUR);
const speechPerDay = counter(DAY, MAX_PER_DAY);
const failedLogins = counter(HOUR, MAX_FAILED_LOGINS_PER_HOUR);

// --- sessions ------------------------------------------------------------------
const digest = (text) => createHash('sha256').update(text).digest();
const sign = (expires) => createHmac('sha256', password).update(`tako-session:${expires}`).digest('base64url');

/** A cookie value that is valid until `expires`; changing the password invalidates every one. */
const sessionValue = (expires) => `${expires}.${sign(expires)}`;

function hasSession(req) {
  const value = (req.headers.cookie ?? '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const [expires, signature] = value?.split('.') ?? [];
  if (!expires || !signature || !(Number(expires) > Date.now())) return false;
  const expected = Buffer.from(sign(expires));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// --- http helpers --------------------------------------------------------------
const reply = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};

class TooLarge extends Error {}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.destroy();
        reject(new TooLarge());
      } else {
        chunks.push(chunk);
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** The last X-Forwarded-For entry is the one our own proxy added; earlier ones are whatever the client claimed. */
const clientAddress = (req) => (req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',').pop().trim();

// --- routes --------------------------------------------------------------------
async function login(req, res) {
  const address = clientAddress(req);
  if (failedLogins.full(address)) return reply(res, 429, { error: 'too many attempts, try again later' });
  let given = '';
  try {
    given = String(JSON.parse((await readBody(req, MAX_LOGIN_BYTES)).toString('utf8')).password ?? '');
  } catch {
    return reply(res, 400, { error: 'bad request' });
  }
  if (!timingSafeEqual(digest(given), digest(password))) {
    failedLogins.take(address);
    return reply(res, 401, { error: 'wrong password' });
  }
  const expires = Date.now() + SESSION_MS;
  const cookie = `${COOKIE}=${sessionValue(expires)}; Path=/api; Max-Age=${SESSION_MS / 1000}; HttpOnly; Secure; SameSite=Strict`;
  return reply(res, 200, { ok: true }, { 'set-cookie': cookie });
}

async function transcribe(req, res) {
  if (!elevenlabsKey) return reply(res, 503, { error: 'speech recognition is not configured' });
  const address = clientAddress(req);
  if (speechPerDay.full('all') || !speechPerAddress.take(address)) return reply(res, 429, { error: 'too many requests' });
  speechPerDay.take('all');
  let audio;
  try {
    audio = await readBody(req, MAX_AUDIO_BYTES);
  } catch {
    return reply(res, 413, { error: 'recording too long' });
  }
  try {
    const form = new FormData();
    form.set('model_id', 'scribe_v2');
    form.set('tag_audio_events', 'false');
    form.set('file', new Blob([audio], { type: req.headers['content-type'] ?? 'audio/webm' }), 'utterance.webm');
    const response = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
      method: 'POST', headers: { 'xi-api-key': elevenlabsKey }, body: form, signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`ElevenLabs returned ${response.status}`);
    const { text, language_code: language } = await response.json();
    return reply(res, 200, { text, language });
  } catch (error) {
    console.error(error.message);
    return reply(res, 502, { error: 'transcription failed' });
  }
}

/** Forwards one Responses API call. Only the key and content type go upstream: no cookies, origin or client headers. */
async function responses(req, res) {
  if (!openaiKey) return reply(res, 503, { error: { message: 'The server has no OpenAI key' } });
  let body;
  try {
    body = await readBody(req, MAX_AGENT_BYTES);
  } catch (error) {
    return reply(res, error instanceof TooLarge ? 413 : 400, { error: { message: 'request too large' } });
  }
  try {
    const upstream = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { authorization: `Bearer ${openaiKey}`, 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(OPENAI_TIMEOUT_MS),
    });
    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    });
    res.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (error) {
    console.error(error.message);
    reply(res, 502, { error: { message: 'OpenAI could not be reached' } });
  }
}

createServer(async (req, res) => {
  const path = (req.url ?? '').split('?')[0];
  if (path === '/health') return reply(res, 200, { ok: true });
  if (req.method === 'POST' && path === '/api/login') return login(req, res);
  if (!hasSession(req)) return reply(res, 401, { error: 'log in first' });
  if (req.method === 'GET' && path === '/api/session') return reply(res, 200, { ok: true });
  if (req.method === 'GET' && path === '/api/openai-status') return reply(res, 200, { available: !!openaiKey });
  if (req.method === 'POST' && path === '/api/openai/v1/responses') return responses(req, res);
  if (req.method === 'POST' && path === '/api/transcribe') return transcribe(req, res);
  return reply(res, 404, { error: 'not found' });
}).listen(PORT, () => console.log(`tako api listening on ${PORT}`));
