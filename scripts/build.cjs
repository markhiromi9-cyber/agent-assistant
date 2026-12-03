'use strict';
const path = require('node:path');
const fs = require('node:fs');

const runtimeDirectories = new Set(['src', 'assets', 'plugins', 'licenses']);
const runtimeFiles = new Set(['package.json', 'LICENSE', 'NOTICE', 'ARTWORK_LICENSE.md']);

function isRuntimePath(file) {
  const relative = String(file).replaceAll('\\', '/').replace(/^\/+/, '');
  if (!relative) return true;
  const parts = relative.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return false;
  return runtimeDirectories.has(parts[0]) || (parts.length === 1 && runtimeFiles.has(parts[0]));
}

async function build({ out } = {}) {
  const { packager } = await import('@electron/packager');
  const root = path.join(__dirname, '..');
  const pkg = require('../package.json');
  for (const sprite of ['starcat-fragile.png', 'silver-dragon-maid.png']) {
    if (!fs.existsSync(path.join(root, 'assets', 'characters', sprite))) {
      throw new Error(`缺少 assets/characters/${sprite} 角色素材`);
    }
  }
  for (const file of runtimeFiles) {
    if (!fs.statSync(path.join(root, file)).isFile()) throw new Error(`Missing runtime file: ${file}`);
  }
  const output = await packager({
    dir: root,
    out: out || path.join(root, 'release'),
    name: 'Agent-Assistant',
    executableName: 'Agent-Assistant',
    platform: 'win32',
    arch: 'x64',
    overwrite: true,
    asar: true,
    icon: path.join(root, 'assets', 'app-icon.ico'),
    electronVersion: require('electron/package.json').version,
    download: { checksums: require('electron/checksums.json') },
    ignore: file => !isRuntimePath(file),
    appVersion: pkg.version,
    win32metadata: {
      ProductName: 'Agent 助手',
      FileDescription: 'Agent 助手 · 桌面陪伴挂件',
    },
  });
  fs.copyFileSync(path.join(root, 'assets', 'app-icon.ico'), path.join(output[0], 'app-icon.ico'));
  console.log(`Built portable app v${pkg.version}: ${output[0]}`);
}

if (require.main === module) build().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { build, isRuntimePath };
