/**
 * main.js — Electron main process
 *
 * Responsibilities:
 *  - Creates a frameless BrowserWindow running app.html
 *  - Runs an HTTP + WebSocket server on WS_PORT
 *      HTTP  → serves viewer.html to any browser
 *      WS    → streams JPEG frames; receives normalized mouse/keyboard events
 *  - Converts normalized (0–1000) viewer coords to content pixels via getContentSize()
 *  - Injects input into the renderer using webContents.sendInputEvent()
 *  - Re-broadcasts window dimensions on resize/maximize so the viewer stays in sync
 */

const { app, BrowserWindow, ipcMain, screen, desktopCapturer } = require('electron');
const { WebSocketServer } = require('ws');
const http = require('http');
const fs   = require('fs');
const path = require('path');

const WS_PORT    = 9000;
const SECRET     = process.env.SCREEN_TOKEN || 'changeme';
const TARGET_FPS = 20;

let mainWindow = null;
let wss        = null;
let captureW   = 1280;
let captureH   = 800;
const browsers = new Set();

// ── Window ─────────────────────────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width:  1280,
    height: 800,
    frame:  false,
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'app.html'));
  mainWindow.on('closed', () => { mainWindow = null; });

  // Push updated dimensions to all viewers on resize/maximize
  const sendDims = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const { width, height } = mainWindow.getBounds();
    const msg = JSON.stringify({ type: 'init', width, height, contentW: width, contentH: height });
    for (const client of browsers) {
      if (client.readyState === 1) client.send(msg);
    }
  };
  mainWindow.on('resize',     sendDims);
  mainWindow.on('maximize',   sendDims);
  mainWindow.on('unmaximize', sendDims);
}

// ── Input injection ────────────────────────────────────────────────────────
// Viewer sends x/y normalized to 0–1000. Convert to content pixels using
// live getContentSize() so resizing and maximizing are handled automatically.
function sendInputToWindow(msg) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = mainWindow.webContents;

  wc.focus();

  const [cW, cH] = mainWindow.getContentSize();
  const x = Math.round(msg.x / 1000 * cW);
  const y = Math.round(msg.y / 1000 * cH);

  if (x < 0 || y < 0 || x > cW || y > cH) return;

  if (msg.type === 'mousemove') {
    wc.send('remote-cursor', { x, y });
  }

  const btn = msg.button === 1 ? 'middle' : msg.button === 2 ? 'right' : 'left';

  switch (msg.type) {
    case 'mousemove':
      wc.sendInputEvent({ type: 'mouseMove', x, y });
      break;
    case 'mousedown':
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: btn, clickCount: 1 });
      break;
    case 'mouseup':
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: btn, clickCount: 1 });
      break;
    case 'dblclick':
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 2 });
      wc.sendInputEvent({ type: 'mouseUp',   x, y, button: 'left', clickCount: 2 });
      break;
    case 'scroll':
      wc.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: -Math.round(msg.deltaY), canScroll: true });
      break;
    case 'keydown':
      wc.sendInputEvent({ type: 'keyDown', keyCode: msg.key });
      break;
    case 'keyup':
      wc.sendInputEvent({ type: 'keyUp', keyCode: msg.key });
      break;
  }
}

// ── HTTP + WebSocket server ────────────────────────────────────────────────
function startWsServer() {
  const viewerFile = path.join(__dirname, 'viewer.html');

  const httpServer = http.createServer((req, res) => {
    fs.readFile(viewerFile, (err, data) => {
      if (err) { res.writeHead(500); res.end('Error'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(data);
    });
  });

  wss = new WebSocketServer({ server: httpServer });

  httpServer.listen(WS_PORT, () => {
    console.log(`[HTTP] Viewer → http://localhost:${WS_PORT}`);
    console.log(`[WS]  Server  → ws://localhost:${WS_PORT}`);
  });

  wss.on('connection', (ws, req) => {
    const url   = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token') || '';

    if (token !== SECRET) {
      ws.close(4001, 'Unauthorized');
      console.warn('[WS] Rejected — bad token');
      return;
    }

    console.log('[WS] Browser client connected');
    browsers.add(ws);

    // Send current window dimensions so the viewer calibrates its aspect ratio
    const { width, height } = mainWindow
      ? mainWindow.getBounds()
      : { width: 1280, height: 800 };

    ws.send(JSON.stringify({ type: 'init', width, height, contentW: width, contentH: height }));

    ws.on('message', (data) => {
      try { sendInputToWindow(JSON.parse(data.toString())); } catch (_) {}
    });

    ws.on('close', () => {
      browsers.delete(ws);
      console.log('[WS] Browser client disconnected');
    });

    ws.on('error', () => browsers.delete(ws));
  });
}

// ── IPC handlers ───────────────────────────────────────────────────────────

ipcMain.on('frame', (_event, jpegBase64) => {
  if (browsers.size === 0) return;
  const msg = JSON.stringify({ type: 'frame', data: jpegBase64 });
  for (const client of browsers) {
    if (client.readyState === 1) client.send(msg, { binary: false });
  }
});

ipcMain.handle('viewer-count', () => browsers.size);

ipcMain.on('win-minimize', () => mainWindow?.minimize());
ipcMain.on('win-maximize', () => mainWindow?.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize());
ipcMain.on('win-close',    () => mainWindow?.close());

ipcMain.on('calibration-hit', (_event, data) => {
  const msg = JSON.stringify({ type: 'calibration-hit', ...data });
  for (const client of browsers) {
    if (client.readyState === 1) client.send(msg);
  }
});

ipcMain.on('capture-dims', (_event, w, h) => {
  captureW = w;
  captureH = h;
  // Send actual video resolution to viewers for display (not used for coord mapping)
  const info = JSON.stringify({ type: 'video-dims', width: w, height: h });
  for (const client of browsers) {
    if (client.readyState === 1) client.send(info);
  }
});

ipcMain.handle('get-window-source', async () => {
  const sources = await desktopCapturer.getSources({ types: ['window'] });
  const win = sources.find(s => s.name === 'My Electron App') || sources[0];
  return win ? win.id : null;
});

ipcMain.handle('get-config', () => ({
  wsPort:    WS_PORT,
  targetFps: TARGET_FPS,
  token:     SECRET,
}));

// ── Lifecycle ──────────────────────────────────────────────────────────────
app.whenReady().then(() => {
  createWindow();
  startWsServer();
});

app.on('window-all-closed', () => {
  if (wss) { wss.clients.forEach(c => c.terminate()); wss.close(); }
  app.quit();
});
