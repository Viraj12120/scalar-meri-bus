const { randomUUID, randomBytes, timingSafeEqual } = require('node:crypto');

const validSession = value => typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value);
const expiry = 2 * 60 * 1000;
const crewSilence = 22 * 1000;

function createBoarding(transit, crewCode) {
  const buses = new Map();
  const expected = Buffer.from(crewCode.trim().toUpperCase());
  const authorized = (credentials, token) => credentials === 'Bearer ' + token;
  const codeMatches = code => {
    const candidate = Buffer.from(typeof code === 'string' ? code.trim().toUpperCase() : '');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  };

  function close(bus, now = Date.now()) {
    if (!bus.windowId) return;
    for (const item of bus.requests) {
      if (item.windowId === bus.windowId) {
        if (item.status !== 'boarded') item.status = 'expired';
        item.expiresAt = now + expiry;
      }
    }
    bus.windowId = null;
    bus.openUntil = null;
    bus.chimes = [];
  }

  function open(bus, now) {
    if (bus.windowId) return;
    bus.windowId = randomUUID();
    bus.openUntil = now + expiry;
  }

  function maintain(now) {
    for (const [id, bus] of buses) {
      if (bus.windowId && (now >= bus.openUntil || now - bus.contactAt > crewSilence)) close(bus, now);
      bus.requests = bus.requests.filter(item => !item.expiresAt || item.expiresAt > now);
      bus.chimes = bus.chimes.filter(item => item.expiresAt > now);
      if ((bus.departedAt && now - bus.departedAt > expiry) || now - bus.contactAt > 30 * 60 * 1000) {
        buses.delete(id);
      }
    }
  }

  function current(bus, action) {
    return Boolean(bus.windowId && bus.windowId === action.windowId && bus.arrivalId === action.arrivalId);
  }

  function state(bus) {
    const { id, vehicle, number, operator, direction, origin, stops, arrivalId, windowId, lastChime, chimes } = bus;
    return { id, vehicle, number, operator, direction, origin, stops, arrivalId, windowId,
      stopped: !bus.departedAt, open: Boolean(windowId), lastChime, chimes: chimes.map(event => event.sequence) };
  }

  function view(item) {
    const { id, arrivalId, windowId, destination, destinationId, status, createdAt } = item;
    return { id, arrivalId, windowId, destination, destinationId, status, createdAt };
  }

  return function handle(req, url, action, json) {
    const { method, headers } = req;
    const path = url.pathname;
    const q = name => url.searchParams.get(name) || '';
    const error = (status, message) => json(status, { error: message });
    const conflict = () => error(409, 'This boarding window is no longer available.');

    if (method === 'GET' && path === '/transit/status') return json(200, transit.metrics);
    if (method === 'GET' && path === '/transit/stops') {
      if (!transit.metrics.ready) return error(503, 'Bus routes are unavailable.');
      return json(200, transit.search(q('q').slice(0, 160), q('origin') === '1', q('network')));
    }
    if (method === 'GET' && path === '/transit/plan') {
      const from = transit.publicStop(q('from')), to = transit.publicStop(q('to'));
      if (!from || !to || from.id === to.id) return error(400, 'Choose two different stops.');
      const routes = transit.direct(from.id, to.id);
      const transfer = routes.length ? null : transit.viaOneStop(from.id, to.id);
      return json(200, { from, to, count: routes.length, routes: routes.slice(0, 8), transfer });
    }
    if (method === 'GET' && path === '/transit/routes') {
      const from = transit.publicStop(q('from'));
      if (!from) return error(400, 'Choose a boarding stop.');
      return json(200, transit.routesAt(from.id, q('q').slice(0, 80)));
    }

    if (method === 'GET' && path === '/transit/crew-route') {
      const stop = transit.publicStop(q('from'));
      const selected = stop && transit.boarding(stop.id, q('option'));
      if (!selected) return error(404, 'Choose the boarding stop and route again.');
      const { stops, ...route } = selected;
      return json(200, { stop, route });
    }

    const now = Date.now();
    maintain(now);
    if (method === 'POST' && path === '/crew/register') {
      if (!codeMatches(action.code)) return error(403, 'Check the crew access code.');
      const vehicle = typeof action.vehicle === 'string' ? action.vehicle.trim().replace(/\s+/g, ' ').toUpperCase() : '';
      if (!/^[A-Z0-9 -]{2,24}$/.test(vehicle)) return error(400, 'Enter the registration number or fleet number on the bus.');
      const route = transit.boarding(action.origin, action.optionId);
      if (!route) return error(400, 'Choose the route and direction from this stop first.');
      if ([...buses.values()].some(bus => !bus.departedAt && bus.vehicle === vehicle)) {
        return error(409, 'Crew already registered this vehicle. Use its existing crew page.');
      }
      if (buses.size >= 250) return error(429, 'Too many active crew sessions. Try again later.');
      const id = randomUUID();
      const token = randomBytes(24).toString('hex');
      const bus = { ...route, id, token, vehicle, contactAt: now, arrivalId: randomUUID(), windowId: null,
        lastChime: 0, chimes: [], requests: [] };
      buses.set(id, bus);
      return json(201, { id, token });
    }

    if (method === 'GET' && path === '/state') {
      const session = q('session'), origin = q('origin');
      if (!validSession(session) || !transit.publicStop(origin)) return error(400, 'Choose a boarding stop.');
      const nearby = [...buses.values()].filter(bus => bus.origin === origin);
      const requests = nearby.flatMap(bus => bus.requests.filter(item => item.session === session).map(view));
      return json(200, { buses: nearby.map(state), requests, now });
    }

    const [, area, id, extra] = path.split('/');
    const bus = buses.get(id);
    if (!bus) return error(404, 'Bus or action not found.');
    const crewAction = ['crew', 'bus', 'speaker', 'acknowledge', 'boarded'].includes(area);
    if (crewAction && !authorized(headers.authorization, bus.token)) return error(403, 'Use the registered crew page.');
    if (method === 'GET' && area === 'crew' && !extra) {
      bus.contactAt = now;
      return json(200, { bus: state(bus), stop: transit.publicStop(bus.origin),
        requests: bus.requests.map(view) });
    }

    if (method !== 'POST') return error(404, 'Bus or action not found.');
    if (crewAction) bus.contactAt = now;

    if (area === 'bus' && ['open', 'close', 'depart'].includes(extra)) {
      if (bus.departedAt) return conflict();
      if (extra === 'open') open(bus, now);
      else close(bus, now);
      if (extra === 'depart') bus.departedAt = now;
      return json(200, state(bus));
    }

    if (extra || !['speaker', 'acknowledge', 'boarded', 'boarding', 'chime'].includes(area)) {
      return error(404, 'Bus or action not found.');
    }
    if (area === 'acknowledge' || area === 'boarded') {
      const item = bus.requests.find(record => record.id === action.requestId
        && record.arrivalId === action.arrivalId && record.windowId === action.windowId);
      if (!item || item.status === 'expired') return conflict();
      if (item.status === 'boarded' && area === 'boarded') return json(200, view(item));
      if (!current(bus, action)) return conflict();
      if (item.status !== 'boarded') item.status = area === 'boarded' ? 'boarded' : 'acknowledged';
      return json(200, view(item));
    }
    if (!current(bus, action)) return conflict();

    if (area === 'speaker') {
      if (!bus.chimes.some(event => event.sequence === action.sequence)) return conflict();
      return json(200, { sequence: action.sequence });
    }
    if (!validSession(action.session)) return error(400, 'Invalid rider session.');
    if (action.origin !== bus.origin || !bus.stops.includes(action.destination)) return conflict();
    if (area === 'chime') {
      const sequence = ++bus.lastChime;
      bus.chimes.push({ sequence, expiresAt: now + 5000 });
      return json(200, { sequence });
    }
    const existing = bus.requests.find(item => current(bus, item) && item.session === action.session && item.destinationId === action.destination);
    if (existing) return json(200, { request: view(existing), duplicate: true });
    if (bus.requests.length >= 100) return error(429, 'This bus has reached its boarding request limit.');
    const item = { id: randomUUID(), session: action.session, arrivalId: bus.arrivalId, windowId: bus.windowId,
      destinationId: action.destination, destination: transit.publicStop(action.destination).name, status: 'pending', createdAt: now };
    bus.requests.push(item);
    return json(201, { request: view(item), duplicate: false });
  };
}
module.exports = { createBoarding };
