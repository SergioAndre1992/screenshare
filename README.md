# Electron ScreenShare

Stream your Electron app window to any browser with full mouse and keyboard control.  
No Python, no VNC, no extra servers — the Electron app **is** the server.

## How it works

```
app.html (Electron renderer)
  └─ desktopCapturer → JPEG frames via IPC
       └─ main.js — HTTP + WebSocket server (port 9000)
            ├─ serves viewer.html at http://localhost:9000
            ├─ broadcasts JPEG frames to connected browsers
            └─ receives normalized mouse/keyboard events → sendInputEvent
```

- The window is **frameless** — the custom title bar (close/minimize/maximize) is fully web content and reachable via remote input.
- Mouse coordinates are **normalized to 0–1000** in both axes in the viewer and converted to content pixels in `main.js` using `getContentSize()`. This makes the mapping resolution-independent and correct across window resize and maximize.
- The viewer serves itself over HTTP from the same port as the WebSocket — just open `http://localhost:9000` in any browser.

## File structure

```
electron-screenshare/
├── package.json
└── src/
    ├── main.js        — Electron main process, HTTP+WS server, input injection
    ├── preload.js     — Secure contextBridge IPC API
    ├── app.html       — Electron app UI (replace content with your own)
    └── viewer.html    — Remote viewer, served at http://localhost:9000
```

## Quick start

```cmd
npm install
set SCREEN_TOKEN=yourpassword
npm start
```

Open `http://localhost:9000` in any browser, enter the token, and click **INPUT ON** to enable remote control.

## Configuration

| Variable | Default | Where | Description |
|---|---|---|---|
| `WS_PORT` | `9000` | `main.js` | HTTP + WebSocket port |
| `SECRET` | `changeme` | env `SCREEN_TOKEN` | Auth token for viewer connections |
| `TARGET_FPS` | `20` | `main.js` | Capture frame rate |
| `DEBUG` | `false` | `app.html`, `viewer.html` | Show debug overlays (remote cursor dot, footer stats) |

## Integrating your app

Replace the content inside `#calib-grid` in `src/app.html` with your actual UI.  
Keep the screen capture + streaming script block at the bottom of `app.html` unchanged.

## Internet access

```cmd
ngrok http 9000
```

In the viewer connect to: `wss://abc123.ngrok-free.app`

## Security

- Always set a strong `SCREEN_TOKEN` via the environment variable
- For production use a TLS reverse proxy (nginx/caddy) in front of port 9000
- Input control is **off by default** in the viewer — the user must enable it explicitly
