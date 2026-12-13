const assert = require('node:assert/strict');
const test = require('node:test');
const { createServer } = require('./server.cjs');
const { createTransit } = require('./transit.cjs');

// Small route graph for deterministic tests. Production imports the Delhi GTFS feed.
const transit = createTransit({
  version: 'unit test',
  networks: [{id:'delhi',name:'Delhi'},{id:'pune',name:'Pune'}],
  stops: {
    '1': ['Kashmere Gate', 'AA10', 28.66, 77.23],
    '2': ['Central Interchange', 'AA11', 28.61, 77.23],
    '3': ['Lajpat Nagar', 'AA12', 28.57, 77.24],
    '4': ['Dwarka Sector 21', 'AA13', 28.56, 77.06],
    '5': ['Kashmere Gate', 'AA14', 28.68, 77.26],
    '6': ['Final Stop', 'AA15', 28.55, 77.1],
    'pune-1': ['Kashmere Gate', 'PU01', 18.51, 73.86, 'pune'],
    'pune-2': ['Swargate', 'PU02', 18.5, 73.86, 'pune'],
    'pune-3': ['Katraj', 'PU03', 18.46, 73.86, 'pune']
  },
  routes: { A: ['100', 'DTC'], B: ['100R', 'DTC'], C: ['222', 'DTC'], D: ['999', 'DTC'], 'pune-A': ['10', 'PMPML'] },
  patterns: [
    ['A', 'Lajpat Nagar', [['1', true, true], ['2', true, true], ['3', true, true]]],
    ['B', 'Kashmere Gate', [['3', true, true], ['2', true, true], ['1', true, true]]],
    ['C', 'Dwarka Sector 21', [['2', true, true], ['4', true, true]]],
    ['D', 'Final Stop', [['1', false, true], ['5', true, false], ['6', true, true]]],
    ['pune-A', 'Katraj', [['pune-1', true, true], ['pune-2', true, true], ['pune-3', true, true]]]
  ]
});

const session = 'a'.repeat(32), stranger = 'b'.repeat(32);
const crewCode = 'unit-crew';
async function start(t) {
  const server = createServer(undefined, transit, crewCode);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function call(path, body, token) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetch('http://127.0.0.1:' + server.address().port + path, {
      method: body === undefined ? 'GET' : 'POST', headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  }
  async function register(origin = '1', route = '100', vehicle = 'FLEET 100') {
    const choices = (await call('/transit/routes?' + new URLSearchParams({ from: origin, q: route }))).data;
    const candidate = choices.find(item => item.number === route);
    const response = await call('/crew/register', { origin, optionId: candidate.id, code: crewCode, vehicle });
    assert.equal(response.status, 201);
    const { id, token } = response.data;
    const result = await call('/bus/' + id + '/open', {}, token);
    assert.equal(result.status, 200);
    return { id, token, bus: result.data };
  }
  return { call, register };
}

const scopes = bus => ({ arrivalId: bus.arrivalId, windowId: bus.windowId });
const rider = (bus, destination = '3') => ({ ...scopes(bus), session, origin: bus.origin, destination });

test('Dynamic search, Hindi sounds, platform groups and direction-aware plans', async t => {
  const { call } = await start(t);
  const search = await call('/transit/stops?' + new URLSearchParams({ q: 'कश्मीरी गेट', network: 'delhi' }));
  assert.deepEqual(search.data.map(stop => stop.id), ['1', '5']);
  assert.match(search.data[0].label, /AA10/);
  const merged = await call('/transit/stops?q=Cashmergate&network=delhi');
  assert.deepEqual(merged.data.map(stop => stop.id), ['1', '5']);
  const direct = await call('/transit/plan?from=1&to=3');
  assert.equal(direct.data.count, 1);
  assert.equal(direct.data.routes[0].number, '100');
  assert.equal((await call('/transit/plan?from=3&to=1')).data.routes[0].number, '100R');
  const change = await call('/transit/plan?from=1&to=4');
  assert.equal(change.data.count, 0);
  assert.equal(change.data.transfer.stop.id, '2');
  assert.equal(change.data.transfer.second.number, '222');
  assert.equal((await call('/transit/plan?from=1&to=6')).data.transfer, null);
  assert.equal((await call('/transit/plan?from=5&to=5')).status, 400);
});

test('Crew requires access and a route from its selected stop', async t => {
  const { call, register } = await start(t);
  assert.equal((await call('/crew/register', { code: 'wrong' })).status, 403);
  assert.equal((await call('/crew/register', { code: crewCode, vehicle: 'B1', origin: '3', optionId: '0-0' })).status, 400);
  const { id, token } = await register();
  assert.equal((await call('/crew/' + id)).status, 403);
  assert.equal((await call('/bus/' + id + '/close', {}, 'wrong')).status, 403);
  assert.equal((await call('/crew/' + id, undefined, token)).data.bus.vehicle, 'FLEET 100');
});

test('Requests and chimes stay on the right bus, origin and boarding window', async t => {
  const { call, register } = await start(t);
  const a = await register(), b = await register('3', '100R', 'FLEET 200');
  assert.deepEqual((await call('/state?origin=1&session=' + session)).data.buses.map(bus => bus.id), [a.id]);
  const sent = await call('/boarding/' + a.id, rider(a.bus));
  assert.equal(sent.status, 201);
  assert.equal((await call('/boarding/' + a.id, rider(a.bus))).data.duplicate, true);
  assert.equal((await call('/boarding/' + a.id, rider(a.bus, '4'))).status, 409);
  assert.equal((await call('/boarding/' + a.id, { ...rider(a.bus), origin: '5' })).status, 409);
  assert.equal((await call('/state?origin=1&session=' + stranger)).data.requests.length, 0);
  assert.equal((await call('/crew/' + b.id, undefined, b.token)).data.requests.length, 0);
  const ack = { ...scopes(a.bus), requestId: sent.data.request.id };
  assert.equal((await call('/acknowledge/' + a.id, ack, b.token)).status, 403);
  assert.equal((await call('/acknowledge/' + a.id, ack, a.token)).data.status, 'acknowledged');
  assert.equal((await call('/acknowledge/' + a.id, ack, a.token)).data.status, 'acknowledged');
  assert.equal((await call('/state?origin=1&session=' + session)).data.requests[0].status, 'acknowledged');
  const chime = (await call('/chime/' + a.id, rider(a.bus))).data;
  assert.equal((await call('/speaker/' + a.id, { ...scopes(a.bus), ...chime }, a.token)).status, 200);
  assert.equal((await call('/crew/' + b.id, undefined, b.token)).data.bus.lastChime, 0);
});

test('Close, depart and reopen invalidate old actions and allow a fresh request', async t => {
  const { call, register } = await start(t);
  const { id, token, bus } = await register();
  const sent = (await call('/boarding/' + id, rider(bus))).data;
  const chime = (await call('/chime/' + id, rider(bus))).data;
  await call('/bus/' + id + '/close', {}, token);
  const crew = (await call('/crew/' + id, undefined, token)).data;
  assert.equal(crew.requests[0].status, 'expired');
  assert.equal((await call('/speaker/' + id, { ...scopes(bus), ...chime }, token)).status, 409);
  const reopened = (await call('/bus/' + id + '/open', {}, token)).data;
  assert.notEqual(reopened.windowId, bus.windowId);
  assert.equal((await call('/acknowledge/' + id, { ...scopes(bus), requestId: sent.request.id }, token)).status, 409);
  assert.equal((await call('/boarding/' + id, rider(reopened))).status, 201);
  await call('/bus/' + id + '/depart', {}, token);
  assert.equal((await call('/chime/' + id, rider(reopened))).status, 409);
  const returned = await register();
  assert.notEqual(returned.bus.arrivalId, bus.arrivalId);
});

test('Crew can record successful boarding and it survives closure and departure', async t => {
  const { call, register } = await start(t);
  const { id, token, bus } = await register();
  const another = await register('3', '100R', 'OTHER BUS');
  const boarded = (await call('/boarding/' + id, rider(bus))).data.request;
  const unboarded = (await call('/boarding/' + id, { ...rider(bus), session: stranger })).data.request;
  const action = { ...scopes(bus), requestId: boarded.id };
  assert.equal((await call('/boarded/' + id, action, another.token)).status, 403);
  assert.equal((await call('/boarded/' + id, { ...action, windowId: 'old' }, token)).status, 409);
  assert.equal((await call('/acknowledge/' + id, action, token)).data.status, 'acknowledged');
  assert.equal((await call('/boarded/' + id, action, token)).data.status, 'boarded');
  assert.equal((await call('/acknowledge/' + id, action, token)).data.status, 'boarded');
  await call('/bus/' + id + '/close', {}, token);
  await call('/bus/' + id + '/depart', {}, token);
  assert.equal((await call('/boarded/' + id, action, token)).data.status, 'boarded');
  assert.equal((await call('/boarded/' + id, { ...action, requestId: unboarded.id }, token)).status, 409);
  const crew = (await call('/crew/' + id, undefined, token)).data;
  assert.deepEqual(crew.requests.map(item => item.status), ['boarded', 'expired']);
  assert.equal((await call('/state?origin=1&session=' + session)).data.requests[0].status, 'boarded');
  assert.equal((await call('/state?origin=1&session=' + stranger)).data.requests[0].status, 'expired');
});

test('City filters and route presets preserve the exact boarding stop', async t => {
  const { call } = await start(t);
  const pune = await call('/transit/stops?q=Kashmere+Gate&network=pune');
  assert.deepEqual(pune.data.map(stop => stop.id), ['pune-1']);
  const misheard = await call('/transit/stops?q=Catredge&network=pune');
  assert.equal(misheard.data[0].name, 'Katraj');
  const truncated = await call('/transit/stops?' + new URLSearchParams({ q: 'स्वार्गे', network: 'pune' }));
  assert.equal(truncated.data[0].name, 'Swargate');
  const plan = await call('/transit/plan?from=pune-1&to=pune-2');
  const params = new URLSearchParams({ from: 'pune-1', option: plan.data.routes[0].id });
  const preset = await call('/transit/crew-route?' + params);
  assert.equal(preset.data.stop.network, 'pune');
  assert.equal(preset.data.route.number, '10');
  params.set('from', '1');
  assert.equal((await call('/transit/crew-route?' + params)).status, 404);
  assert.equal((await call('/crew-code')).status, 404);
});
