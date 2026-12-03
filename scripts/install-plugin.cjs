'use strict';

// Installs or uninstalls the native Antigravity plugin bundle into
// ~/.gemini/config/plugins/antigravity-maid-widget/
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const sourceDir = path.join(root, 'plugins', 'antigravity-maid-widget');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'antigravity-maid-widget');

function install({ source = sourceDir, target = targetDir } = {}) {
  if (!fs.existsSync(path.join(source, 'plugin.json'))) {
    throw new Error('Plugin source directory is missing plugin.json: ' + source);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true });

  // Write resolved absolute paths for mcp.cjs and hook-notify.cjs so Antigravity
  // can spawn both stdio MCP and lifecycle hooks from any workspace cwd.
  const mcpPath = path.join(target, 'mcp.cjs');
  const mcpConfig = {
    mcpServers: {
      'antigravity-maid-widget': {
        command: 'node',
        args: [mcpPath],
      },
    },
  };
  fs.writeFileSync(path.join(target, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');

  const hookPath = path.join(target, 'hook-notify.cjs');
  const hookCmd = `node "${hookPath}"`;
  const hooksConfig = {
    'antigravity-maid-telemetry': {
      SessionStart: [{ type: 'command', command: hookCmd, timeout: 5 }],
      PreInvocation: [{ type: 'command', command: hookCmd, timeout: 5 }],
      PostInvocation: [{ type: 'command', command: hookCmd, timeout: 5 }],
      Stop: [{ type: 'command', command: hookCmd, timeout: 5 }],
    },
  };
  fs.writeFileSync(path.join(target, 'hooks.json'), JSON.stringify(hooksConfig, null, 2) + '\n', 'utf8');
  return target;
}

function uninstall({ target = targetDir } = {}) {
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  }
  return false;
}

if (require.main === module) {
  const targetIdx = process.argv.indexOf('--target');
  const resolvedTarget = targetIdx !== -1 && process.argv[targetIdx + 1]
    ? path.resolve(process.argv[targetIdx + 1])
    : targetDir;
  if (process.argv.includes('--uninstall')) {
    const removed = uninstall({ target: resolvedTarget });
    console.log(removed ? `Removed Antigravity plugin from ${resolvedTarget}` : `Plugin was not installed at ${resolvedTarget}`);
  } else {
    const dest = install({ target: resolvedTarget });
    console.log(`Installed Agent 助手 (Agent Assistant) plugin to:\n  ${dest}`);
    console.log('Antigravity will automatically discover it on the next turn (or toggle it in Customizations).');
  }
}

module.exports = { install, uninstall, sourceDir, targetDir };
