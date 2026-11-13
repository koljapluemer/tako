// The in-page agent's trace: the same JSONL lines as bridge/src/trace.ts, appended to work/traces by the dev server.
// Outside `vite` dev there is nowhere to write, so tracing is a no-op.

export type Trace = { session: string; write: (event: string, fields: Record<string, unknown>) => void };

const newSession = () => `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`;

export function createTrace(source: string): Trace {
  const session = newSession();
  // Chained so lines land in the order they were written.
  let queue = Promise.resolve();
  return {
    session,
    write(event, fields) {
      if (!import.meta.env.DEV) return;
      const line = JSON.stringify({ ts: new Date().toISOString(), session, source, event, ...fields });
      queue = queue
        .then(() => fetch('/__dev/trace', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session, line }) }))
        .then(() => undefined, (error) => console.warn('tako trace write failed', error));
    },
  };
}
