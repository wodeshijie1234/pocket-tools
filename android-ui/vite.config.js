import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// 把 pdfjs-dist 的 cmaps / standard_fonts 拷进构建产物（不把 2MB 资源放进仓库；每次构建自动补齐）
function copyPdfjsAssets() {
  const copyDir = (src, dst) => {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(dst, { recursive: true });
    for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(dst, f));
  };
  return {
    name: 'copy-pdfjs-assets',
    closeBundle() {
      const outDir = path.resolve(__dirname, '../android/build/frame-ui/pdfjs');
      copyDir(path.resolve(__dirname, '../node_modules/pdfjs-dist/cmaps'), path.join(outDir, 'cmaps'));
      copyDir(path.resolve(__dirname, '../node_modules/pdfjs-dist/standard_fonts'), path.join(outDir, 'standard_fonts'));
    }
  };
}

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
  plugins: [copyPdfjsAssets()],
  // 本机沙箱的 safe-delete 会拦截 vite 清空 outDir（pdfjs 资源 200+ 文件），改为覆盖写入不清目录
  build: { emptyOutDir: false },
  // 本机沙箱的 safe-delete 会拦截 vite 清空 outDir（pdfjs 资源 200+ 文件），改为覆盖写入不清目录
  build: { emptyOutDir: false },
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
