// 桌面版：用 Electron 开一个窗口跑打包好的网页版（../dist），不需要浏览器
const { app, BrowserWindow, Menu, net, protocol, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// 双显卡的笔记本用独立显卡
app.commandLine.appendSwitch('force_high_performance_gpu');

// 用 app:// 读游戏文件：比 file:// 少很多限制（模块脚本、fetch 贴图都正常），本地存档也能存
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// 开发时是仓库里的 dist/；装好以后 main.cjs 在 resources/app.asar 里，往上一层就是 resources/dist
const DIST = path.join(__dirname, '..', 'dist');

function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 1280,
    minHeight: 720,
    title: '吉安麻将',
    backgroundColor: '#0b0806',
    icon: path.join(__dirname, 'icon.png'),
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });
  // F11 切换全屏，Esc 退出全屏
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      e.preventDefault();
    } else if (input.key === 'Escape' && win.isFullScreen()) {
      win.setFullScreen(false);
      e.preventDefault();
    }
  });
  // 页面里的外部链接交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  void win.loadURL('app://game/index.html');
}

// 只开一个窗口：再双击图标就把已经开着的窗口提到前面
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    protocol.handle('app', req => {
      const file = path.join(DIST, decodeURIComponent(new URL(req.url).pathname));
      if (!file.startsWith(DIST + path.sep)) return new Response('不能读这个文件', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
