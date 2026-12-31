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

// 本地预览（vite serve）不会替换 define 常量，这里把内置免费接口密钥注入到页面全局，保证预览也能开箱对话
function injectRuntimeKeys() {
  return {
    name: 'inject-runtime-keys',
    apply: 'serve',
    transformIndexHtml(html) {
      const zhipu = String(secrets.ZHIPU_KEY || process.env.POCKET_ZHIPU_KEY || '');
      return {
        html,
        tags: [{ tag: 'script', attrs: { 'data-runtime-keys': '1' }, children: `window.__POCKET_RUNTIME_ZHIPU_KEY__=${JSON.stringify(zhipu)};`, injectTo: 'head-prepend' }]
      };
    }
  };
}

export default defineConfig({
  plugins: [copyPdfjsAssets(), injectRuntimeKeys()],
  // 构建前清空 outDir，避免旧 hash 资源长期残留（此前因 sandbox 对批量删除的限制关掉了清空）
  build: { emptyOutDir: true },
  define: {
    __POCKET_DEEPSEEK_KEY__: JSON.stringify(String(secrets.DEEPSEEK_KEY || process.env.POCKET_DEEPSEEK_KEY || '')),
    __POCKET_SILICONFLOW_KEY__: JSON.stringify(String(secrets.SILICONFLOW_KEY || process.env.POCKET_SILICONFLOW_KEY || '')),
    __POCKET_RELAY_KEY__: JSON.stringify(String(secrets.RELAY_KEY || process.env.POCKET_RELAY_KEY || '')),
    __POCKET_ZIMAGE_KEY__: JSON.stringify(String(secrets.ZIMAGE_KEY || process.env.POCKET_ZIMAGE_KEY || '')),
    __POCKET_ZHIPU_KEY__: JSON.stringify(String(secrets.ZHIPU_KEY || process.env.POCKET_ZHIPU_KEY || ''))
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
