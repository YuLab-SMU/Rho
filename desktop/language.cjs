const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { localPage } = require('./service.cjs');

const modes = ['system', 'en', 'zh-CN'];
const chinese = {
  'About Rho': '关于 Rho', Services: '服务', 'Hide Rho': '隐藏 Rho', 'Hide Others': '隐藏其他应用',
  'Show All': '全部显示', 'Quit Rho': '退出 Rho', File: '文件', 'Open Folder…': '打开文件夹…',
  'Show Workspace': '显示工作区', Close: '关闭', Edit: '编辑', Undo: '撤销', Redo: '重做',
  Cut: '剪切', Copy: '拷贝', Paste: '粘贴', 'Paste and Match Style': '粘贴并匹配样式',
  Delete: '删除', 'Select All': '全选', 'Start Dictation…': '开始听写…', 'Emoji & Symbols': '表情与符号',
  'Speech': '朗读', 'Start Speaking': '开始朗读', 'Stop Speaking': '停止朗读',
  View: '视图', Language: '语言', 'Follow System': '跟随系统', 'Reconnect to Rho': '重新连接 Rho',
  'Actual Size': '实际大小', 'Zoom In': '放大', 'Zoom Out': '缩小', 'Toggle Full Screen': '切换全屏',
  Window: '窗口', Minimize: '最小化', Zoom: '缩放', 'Bring All to Front': '全部置于顶层',
  Versions: '版本', 'Rho Desktop {0}': 'Rho 桌面端 {0}', 'Bundled Rho {0}': '内置 Rho {0}',
  'Connected Rho {0}': '已连接 Rho {0}', 'Service version unknown': '服务版本未知',
  'Connecting to service…': '正在连接服务…',
  'Copying local service files…': '正在复制本地服务文件…',
  'Verifying local service files…': '正在校验本地服务文件…',
  'Open a project folder in Rho': '在 Rho 中打开项目文件夹',
  'This Rho service does not support the desktop interface.': '此 Rho 服务不支持桌面界面。',
  'Rho could not open this folder.': 'Rho 无法打开此文件夹。',
  'Rho could not connect to its local service.': 'Rho 无法连接本地服务。',
  'Rho Desktop needs API {0} with project listing and opening. Keep using the current service in your browser or CLI. Switch to a compatible version when your work is finished. No service was stopped.':
    'Rho 桌面端需要支持列出和打开项目的 API {0}。请先在浏览器或命令行中继续使用当前服务，完成工作后再切换到兼容版本。所有服务都保持运行。',
  'Check that the folder is available and that you have access to it.': '请确认文件夹可用，且你有权访问。',
  'Check the service log in {0} and try again. Existing sessions have been left running.':
    '请查看 {0} 中的服务日志，然后重试。已有会话仍在运行。',
  'Try Again': '重试', Cancel: '取消', 'Rho could not prepare its local service.': 'Rho 无法准备本地服务。',
  'Check free space and the service files in {0}. Existing services were left running.':
    '请检查可用磁盘空间和 {0} 中的服务文件。已有服务仍在运行。',
  Updates: '更新', 'Check for Updates': '检查更新', 'Update Ready': '更新已就绪',
  'Installs when you quit Rho': '退出 Rho 时安装', 'Restart to Update…': '重启以更新…',
  'Waiting to restart…': '正在等待重启…', 'Rho Desktop {0} is ready': 'Rho 桌面端 {0} 已就绪',
  'Restart failed. Quit Rho to finish updating.': '重启失败。请退出 Rho 以完成更新。',
  'Could not check for updates': '无法检查更新', 'macOS could not verify the update': 'macOS 无法验证更新',
  'Update failed. Try again.': '更新失败，请重试。', 'Downloading {0} · {1}%': '正在下载 {0} · {1}%',
  'Verifying {0}…': '正在验证 {0}…', 'Checking for updates…': '正在检查更新…',
  'No update available': '已是最新版本', 'Unexpected desktop update package': '桌面端更新包不符合预期',
  'Update deferred. The app may still be in use by a service.': '已推迟更新，可能仍有服务在使用此应用。',
  'Downloading {0}…': '正在下载 {0}…', 'Restart Rho Desktop to install {0}?': '重启 Rho 桌面端以安装 {0}？',
  'Save your work before restarting. Your current service and computations will keep running. Rho Desktop uses the new service the next time it starts one.':
    '请在重启前保存工作。当前服务和计算任务会继续运行。下次由桌面端启动服务时将使用新版本。',
  'Restart to Update': '重启以更新', Later: '稍后',
};

function systemLanguage(tag) {
  try {
    const locale = new Intl.Locale(tag).maximize();
    return locale.language === 'zh' && locale.script === 'Hans' ? 'zh-CN' : 'en';
  } catch { return 'en'; }
}

function format(language, source, ...values) {
  const label = language === 'zh-CN' && Object.hasOwn(chinese, source) ? chinese[source] : source;
  return label.replace(/\{(\d+)\}/g, (_, index) => String(values[index]));
}

// Only the main document of a window we opened at a verified service can
// select a language. Child frames, previews and external URLs have no IPC.
function languageController(app, profile, ipcMain, redraw) {
  const file = join(profile, 'language');
  const clients = new Map();
  let mode;
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (modes.includes(saved)) mode = saved;
  } catch { /* Adopt the first WebUI's existing choice on upgrade. */ }
  const state = () => ({ mode: mode ?? 'system', system: systemLanguage(app.getPreferredSystemLanguages()[0] || app.getLocale()) });
  function allowed({ sender, senderFrame }) {
    const target = clients.get(sender);
    return target && senderFrame && senderFrame === sender.mainFrame && localPage(senderFrame.url, target.origin);
  }
  function choose(value) {
    if (!modes.includes(value)) return;
    if (value !== mode) {
      mode = value;
      try { writeFileSync(file, mode, { mode: 0o600 }); }
      catch { /* A read-only profile still permits changes for this run. */ }
    }
    const current = state();
    redraw();
    for (const [contents, target] of clients) {
      if (localPage(contents.getURL(), target.origin)) contents.send('rho-language:changed', current);
    }
  }
  ipcMain.handle('rho-language:read', (event, previous) => {
    if (!allowed(event)) return null;
    if (!mode && modes.includes(previous)) choose(previous);
    return state();
  });
  ipcMain.on('rho-language:set', (event, value) => {
    if (allowed(event)) choose(value);
  });
  return {
    observe(contents, target) {
      clients.set(contents, target);
      contents.once('destroyed', () => clients.delete(contents));
    },
    text(source, ...values) {
      return format(!mode || mode === 'system' ? state().system : mode, source, ...values);
    },
    options() {
      return modes.map(value => ({
        id: 'language-' + value, type: 'radio', checked: value === (mode ?? 'system'),
        label: value === 'system' ? this.text('Follow System') : value === 'en' ? 'English' : '简体中文',
        click: () => choose(value),
      }));
    },
  };
}

module.exports = { systemLanguage, languageController, format };
