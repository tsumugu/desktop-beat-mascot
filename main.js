const { app, BrowserWindow, ipcMain, screen, session, desktopCapturer } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const os = require('node:os');

const page = path.join(__dirname, 'renderer', 'dist', 'desktop-beat-mascot-prototype.html');
const analysisScript = path.join(__dirname, 'analysis', 'run_structure_lab.py');
const analysisDir = process.env.DESKTOP_MASCOT_ANALYSIS_DIR ||
  path.join(os.homedir(), 'Library', 'Application Support', 'desktop-mascot', 'analysis');
let win, child, fullBounds, compact = false, trustedURL = '';

function stopAnalysis() {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null && child.pid) {
    try {
      if (process.platform === 'win32') child.kill();
      else process.kill(-child.pid, 'SIGTERM');
    } catch (err) {
      console.warn('Stopping analysis:', err.message);
    }
  }
  child = null;
}

// Start the optional, previously installed local backend on an ephemeral port.
// No dependency installation, model download, or shell command occurs at launch.
// If Python is unavailable, the exact same UI runs directly from the build.
function startAnalysis() {
  const python = path.join(analysisDir, '.venv', 'bin', 'python');
  if (!fs.existsSync(python) || !fs.existsSync(analysisScript)) return Promise.resolve(null);
  return new Promise(resolve => {
    let settled = false, pending = '';
    const finish = url => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (!url) stopAnalysis();
      resolve(url);
    };
    const timeout = setTimeout(() => finish(null), 8000);
    try {
      child = spawn(python, ['-u', analysisScript, '--port', '0', '--no-browser'], {
        env: { ...process.env, MASCOT_PAGE: page, MASCOT_VOCAL_WORKER: path.join(analysisDir, '.vocal-stream') },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32'
      });
      child.stdout.on('data', data => {
        const str = data.toString();
        process.stdout.write(str);
        if (settled) return;
        pending += str;
        const match = pending.match(/(?:^|\n)http:\/\/127\.0\.0\.1:(\d+)\/\s/);
        if (match) {
          const port = Number(match[1]);
          if (port > 0 && port <= 65535) finish('http://127.0.0.1:' + port + '/');
        }
      });
      child.stderr.on('data', data => process.stderr.write(data));
      child.once('error', err => { console.warn('Local analysis:', err.message); finish(null); });
      child.once('exit', () => finish(null));
    } catch (err) {
      console.warn('Local analysis:', err.message);
      finish(null);
    }
  });
}

function isTrusted(event) {
  return Boolean(win && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame && event.senderFrame.url === trustedURL);
}

function getCornerBounds(width, height) {
  const { workArea } = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  const w = Math.min(width, workArea.width), h = Math.min(height, workArea.height);
  return { x: workArea.x + Math.max(0, workArea.width - w - 24),
    y: workArea.y + Math.max(0, workArea.height - h - 24), width: w, height: h };
}

function setCompact(value) {
  if (!win || win.isDestroyed()) return { compact: false };
  if (value === compact) return { compact };
  win.setIgnoreMouseEvents(false);
  if (value) {
    fullBounds = win.getBounds();
    compact = true;
    win.setBounds(getCornerBounds(340, 330));
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setSkipTaskbar(true);
  } else {
    compact = false;
    win.setAlwaysOnTop(false);
    win.setVisibleOnAllWorkspaces(false);
    win.setSkipTaskbar(false);
    win.setBounds(fullBounds || getCornerBounds(1020, 720));
    win.show();
    win.focus();
  }
  return { compact };
}

ipcMain.handle('set-compact', (event, value) => {
  if (!isTrusted(event)) throw new Error('Untrusted window');
  return setCompact(value === true);
});
ipcMain.on('set-ignore-mouse', (event, ignore) => {
  if (isTrusted(event) && compact) win.setIgnoreMouseEvents(ignore === true, { forward: true });
});
ipcMain.on('move-window-by', (event, delta) => {
  if (!isTrusted(event) || !compact || !Number.isFinite(delta?.dx) || !Number.isFinite(delta?.dy)) return;
  const [x, y] = win.getPosition();
  const limit = v => Math.max(-150, Math.min(150, v));
  win.setPosition(Math.round(x + limit(delta.dx)), Math.round(y + limit(delta.dy)));
});
ipcMain.on('quit-app', event => { if (isTrusted(event)) app.quit(); });

async function createWindow() {
  const bounds = getCornerBounds(1020, 720);
  compact = false;
  fullBounds = bounds;
  win = new BrowserWindow({
    ...bounds, transparent: true, frame: false, hasShadow: false,
    resizable: false, alwaysOnTop: false, skipTaskbar: false,
    fullscreenable: false, backgroundColor: '#00000000', title: 'Desktop Beat Mascot',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      backgroundThrottling: false
    }
  });
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== trustedURL) event.preventDefault();
  });
  win.webContents.on('will-redirect', (event, url) => {
    if (url !== trustedURL) event.preventDefault();
  });
  const local = await startAnalysis();
  if (!win || win.isDestroyed()) { stopAnalysis(); return; }
  trustedURL = local || pathToFileURL(page).href;
  try {
    await win.loadURL(trustedURL);
  } catch (err) {
    console.warn('Local analysis page unavailable:', err.message);
    stopAnalysis();
    if (!win || win.isDestroyed()) return;
    trustedURL = pathToFileURL(page).href;
    await win.loadURL(trustedURL);
  }
}

app.whenReady().then(() => {
  // Existing Electron system-audio bridge, now limited to the app's own page
  // and an explicit user click. No automatic microphone or screen access.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    const permitted = win && !win.isDestroyed() && request.frame === win.webContents.mainFrame &&
      request.frame.url === trustedURL && request.userGesture && request.audioRequested && request.videoRequested;
    if (!permitted) return callback({});
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      if (!sources.length) return callback({});
      callback({ video: sources[0], audio: 'loopback' });
    } catch (err) {
      console.warn('System audio:', err.message);
      callback({});
    }
  });
  void createWindow().catch(err => { console.error(err); app.quit(); });
});
app.on('before-quit', stopAnalysis);
app.on('window-all-closed', () => { stopAnalysis(); app.quit(); });
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow().catch(console.error);
});
