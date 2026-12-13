export async function request(path, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const reply = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(4500)
  });
  if (!reply.ok) {
    const detail = await reply.json().catch(() => ({}));
    const error = new Error(detail.error || 'Meri Bus request failed.');
    error.status = reply.status;
    throw error;
  }
  return reply.json();
}

export function watch(path, update, offline, token) {
  let busy = false, stopped = false;
  let timer;
  async function poll() {
    if (busy || stopped) return;
    clearTimeout(timer);
    busy = true;
    try {
      const started = performance.now();
      const value = await request(path, undefined, token);
      if (!stopped) await update(value, started);
    } catch (error) {
      if (!stopped) offline(error);
    } finally {
      busy = false;
      if (!stopped) timer = setTimeout(poll, 650);
    }
  }
  poll();
  poll.stop = () => { stopped = true; clearTimeout(timer); };
  return poll;
}

export function preferredNetwork() {
  return localStorage.getItem('meri-network') || 'delhi';
}

export function doorState(bus) {
  if (!bus.stopped) return 'Away';
  return bus.open ? 'Stopped · Door open' : 'Stopped · Door closed';
}
