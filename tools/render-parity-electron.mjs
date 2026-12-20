import { app, BrowserWindow, screen } from "electron";

const arg = (name) => {
  const index = process.argv.indexOf(name);

  return index >= 0 ? process.argv[index + 1] : undefined;
};

const url = arg("--url");
const port = arg("--port");
const userData = arg("--user-data");
const mode = arg("--mode") ?? (process.env.CUTFAC_PARITY_SHOW === "1" ? "shown" : "hidden");

if (url === undefined || port === undefined || userData === undefined) {
  console.error(
    "Usage: electron render-parity-electron.mjs --url <page> --port <cdp> --user-data <dir>",
  );
  process.exit(2);
}

if (port === "9222") {
  console.error("Port 9222 is reserved for the development app.");
  process.exit(2);
}

if (process.env.CUTFAC_PARITY_NO_SANDBOX === "1") app.commandLine.appendSwitch("no-sandbox");
if (process.env.CUTFAC_PARITY_FAKE_AUDIO === "1")
  app.commandLine.appendSwitch("disable-audio-output");
if (process.env.CUTFAC_PARITY_SOFTWARE_GL === "1") {
  // Headless runners have no GPU; SwiftShader gives the canvas the shader chroma path.
  app.commandLine.appendSwitch("use-gl", "angle");
  app.commandLine.appendSwitch("use-angle", "swiftshader");
  app.commandLine.appendSwitch("enable-unsafe-swiftshader");
  app.commandLine.appendSwitch("ignore-gpu-blocklist");
}
app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("mute-audio");
app.commandLine.appendSwitch("remote-debugging-port", port);

app.setPath("userData", userData);
app.setPath("sessionData", userData);

process.on("SIGTERM", () => app.quit());
process.on("SIGINT", () => app.quit());

app.on("window-all-closed", () => app.quit());

void app.whenReady().then(async () => {
  if (app.dock) app.dock.hide();

  const board = new BrowserWindow({
    width: 720,
    height: 1280,
    show: false,
    focusable: false,
    frame: false,
    skipTaskbar: true,
    webPreferences: {
      // macOS ignores force-device-scale-factor on Retina displays. Sample one pixel per film pixel.
      zoomFactor: process.platform === "darwin" ? 1 / screen.getPrimaryDisplay().scaleFactor : 1,
      backgroundThrottling: false,
      paintWhenInitiallyHidden: true,
      offscreen: mode === "offscreen",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  board.webContents.on("render-process-gone", () => app.quit());
  board.on("closed", () => app.quit());

  if (mode === "offscreen") board.webContents.setFrameRate(60);

  if (mode === "shown") {
    board.setPosition(-10000, -10000);
    board.showInactive();
  }

  await board.loadURL(url);
});
