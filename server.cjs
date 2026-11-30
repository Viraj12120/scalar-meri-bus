const http = require('node:http');
const fs = require('node:fs');
const page = fs.readFileSync(__dirname + '/index.html');
const buses = [
  { id: 'A', route: 'Demo 1', direction: 'Toward AIIMS', stops: ['AIIMS Main Gate', 'AIIMS Trauma Centre'], open: false, chimes: 0 },
  { id: 'B', route: 'Demo 1', direction: 'Away from AIIMS', stops: ['Hauz Khas'], open: false, chimes: 0 }
];
http.createServer((req, res) => {
  const path = req.url.split('?')[0];
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET' && path === '/') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(page);
  }
  res.setHeader('Content-Type', 'application/json');
  const bus = buses.find(item => path === '/chime/' + item.id);
  if (req.method === 'POST' && path === '/arrive') buses.forEach(item => item.open = true);
  else if (req.method === 'POST' && path === '/depart') buses.forEach(item => item.open = false);
  else if (req.method === 'POST' && bus) {
    const destination = new URL(req.url, 'http://localhost').searchParams.get('destination');
    if (!bus.open || !bus.stops.includes(destination)) {
      res.statusCode = 409;
      return res.end('{}');
    }
    bus.chimes++;
  } else if (req.method !== 'GET' || path !== '/state') {
    res.statusCode = 404;
    return res.end('{}');
  }
  res.end(JSON.stringify(buses));
}).listen(Number(process.env.PORT || 1000), '0.0.0.0', () => console.log('Meri Bus is running'));
