import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const secretsPath = path.resolve(__dirname, '../signing/local-secrets.json');

function loadLocalSecrets() {
  try {
    if (fs.existsSync(secretsPath)) {
      const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch { /* ignore */ }
  return {};
}

const secrets = loadLocalSecrets();

export default defineConfig({
  define: {
    __POCKET_DEEPSEEK_KEY__: JSON.stringify(String(secrets.DEEPSEEK_KEY || process.env.POCKET_DEEPSEEK_KEY || '')),
    __POCKET_SILICONFLOW_KEY__: JSON.stringify(String(secrets.SILICONFLOW_KEY || process.env.POCKET_SILICONFLOW_KEY || '')),
    __POCKET_RELAY_KEY__: JSON.stringify(String(secrets.RELAY_KEY || process.env.POCKET_RELAY_KEY || '')),
    __POCKET_ZIMAGE_KEY__: JSON.stringify(String(secrets.ZIMAGE_KEY || process.env.POCKET_ZIMAGE_KEY || ''))
  },
  server: {
    proxy: {
      '/__translate_yd': {
        target: 'https://m.youdao.com',
        changeOrigin: true,
        rewrite: () => '/translate'
      }
    }
  }
});
