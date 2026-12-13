import { defineConfig } from 'vite';

const backend = 'http://127.0.0.1:8788';
const proxyPaths = [
  '/transit/', '/voice/', '/crew/', '/bus/', '/state',
  '/boarding/', '/chime/', '/acknowledge/', '/boarded/', '/speaker/'
];
const proxy = {
  '/crew-code': {
    target: 'http://127.0.0.1:8789',
    changeOrigin: true,
    headers: { origin: backend }
  },
  ...Object.fromEntries(proxyPaths.map(path => [path, {
    target: backend,
    changeOrigin: true,
    configure: server => server.on('proxyReq', request => request.removeHeader('origin'))
  }]))
};

export default defineConfig({
  server: { proxy }
});
