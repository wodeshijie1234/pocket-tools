// Serve just the UI and its preview dependencies on loopback. Keep signing files outside the roots.
import {createServer} from 'vite';
import {resolve} from 'node:path';
const server = await createServer({
  root: resolve('android-ui'),
  server:{
    host:'127.0.0.1', port:5210, strictPort:true, cors:false,
    fs:{allow:['android-ui','node_modules','scripts/test-encoder.js','scripts/preview-queue.js'].map(p => resolve(p))}
  }
});
await server.listen();
server.printUrls();
