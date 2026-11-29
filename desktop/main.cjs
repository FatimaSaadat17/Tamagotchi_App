const { app, BrowserWindow, clipboard, dialog, ipcMain, Notification, powerMonitor, safeStorage, screen, shell } = require('electron');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const { promisify } = require('node:util');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createManagedBackend } = require('./managed-backend.cjs');
const { createReminderScheduler } = require('./reminders.cjs');
const { createCalendarConnections } = require('./calendar-connections.cjs');
const { readCalendarConfig } = require('./calendar-config.cjs');
const { createMacCalendar } = require('./mac-calendar.cjs');
const { createICloudSync } = require('./icloud-sync.cjs');

const runFile = promisify(execFile);
const rendererPath = path.join(__dirname, '../frontend/dist/index.html');
const rendererUrl = pathToFileURL(rendererPath).href;
const managed = app.isPackaged || process.argv.includes('--managed');
let api = 'http://127.0.0.1:8080';
let runtime;
let reminders;
let calendars;
let macCalendar;
let iCloud;
const activeNotifications = new Set();
let quitting = false;
let backendReady = !managed;
let startupStatus = 'Starting Pocket Pet…';

async function requestBackend(route, payload, timeout = 65000) {
  try {
    const options = payload === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    };
    const response = await fetch(api + route, { ...options, signal: AbortSignal.timeout(timeout) });
    return response.ok ? { data: await response.json() } : { status: response.status };
  } catch {
    return { status: 503 };
  }
}

ipcMain.handle('pet:day-plan', async (_, request) => {
  const { data, status } = await requestBackend('/api/day-plans/suggest', request, 125000);
  return data ? { plan: data } : { status };
});

function fromRenderer(event) {
  return event.senderFrame?.url === rendererUrl && event.senderFrame === event.sender.mainFrame;
}

ipcMain.handle('icloud:sync', async (event, action, input) => {
  if (!fromRenderer(event) || !iCloud) return { unavailable: true };
  if (!['enable', 'disable', 'sync'].includes(action)) return { error: 'Unknown iCloud action.' };
  try {
    return await iCloud.run(action, input);
  } catch {
    return { error: 'Could not open local iCloud settings.' };
  }
});

ipcMain.on('pet:sync-reminders', (event, entries) => {
  if (fromRenderer(event)) {
    reminders?.replace(entries);
  }
});

for (const method of ['list', 'connect', 'cancelConnect', 'disconnect', 'sync', 'signInStatus', 'openSignIn', 'copySignIn']) {
  ipcMain.handle('calendars:' + method, async (event, input) => {
    if (!fromRenderer(event) || !calendars) return { error: 'Open the Pocket Pet desktop app to connect calendars.' };
    try {
      const result = await calendars[method](input);
      return { data: result === undefined ? true : result };
    } catch (error) {
      return { error: error.message || 'Pocket Pet could not complete the calendar action.' };
    }
  });
}

const calendarSettings = {
  openAccounts: 'x-apple.systempreferences:com.apple.Internet-Accounts-Settings.extension',
  openPrivacy: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars',
};
for (const method of ['choices', 'select', 'events', ...Object.keys(calendarSettings)]) {
  ipcMain.handle('mac-calendar:' + method, async (event, input) => {
    if (!fromRenderer(event) || !macCalendar) return { unavailable: true };
    try {
      if (Object.hasOwn(calendarSettings, method)) {
        await shell.openExternal(calendarSettings[method]);
        return { data: true };
      }
      return { data: (await macCalendar[method](input)) ?? true };
    } catch (error) {
      return { error: error.message || 'Could not open Mac calendar settings.' };
    }
  });
}

ipcMain.handle('pet:chat', async (_, message) => {
  if (typeof message !== 'string' || !message.trim() || message.length > 500) {
    return { error: 'Write a message between 1 and 500 characters.' };
  }
  const { data, status } = await requestBackend('/api/chat', { message: message.trim() });
  if (data) return data;
  if (status === 402) return { error: 'Ollama Cloud needs usage credits before Pochita can reply.' };
  return { error: status === 503 ? 'Start the Spring Boot backend and try again.'
    : 'Pochita couldn’t reply. Check that Ollama is running and signed in.' };
});

ipcMain.handle('pet:create-chat-thread', () => requestBackend('/api/chat/threads', {}));

ipcMain.handle('pet:chat-history', (_, id) => {
  if (!Number.isSafeInteger(id) || id < 1) return { status: 400 };
  return requestBackend('/api/chat/threads/' + id + '/messages');
});

ipcMain.handle('pet:send-chat-message', (_, id, message, context) => {
  if (!Number.isSafeInteger(id) || id < 1 || typeof message !== 'string' || !message.trim() || message.length > 500) {
    return { status: 400 };
  }
  if (context !== undefined && (!Array.isArray(context) || context.length > 20 || context.some((item) =>
    !item || !['USER', 'ASSISTANT'].includes(item.role) || typeof item.content !== 'string' || item.content.length > 12000))) {
    return { status: 400 };
  }
  return requestBackend('/api/chat/threads/' + id + '/messages', { message: message.trim(), context });
});

function createWindow() {
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const margin = Math.min(16, Math.floor(Math.min(workArea.width, workArea.height) / 4));
  const width = Math.min(360, workArea.width - 2 * margin);
  const height = Math.min(530, workArea.height - 2 * margin);

  const window = new BrowserWindow({
    width,
    height,
    x: workArea.x + workArea.width - width - margin,
    y: workArea.y + workArea.height - height - margin,
    minWidth: Math.min(330, width),
    minHeight: Math.min(420, height),
    backgroundColor: '#788334',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  if (backendReady) {
    if (existsSync(rendererPath)) void window.loadFile(rendererPath);
  } else {
    void window.loadFile(path.join(__dirname, 'startup.html')).then(() => displayStatus(window)).catch(() => {});
  }
  return window;
}

function displayStatus(window) {
  if (window.isDestroyed()) return;
  return window.webContents.executeJavaScript(
    'if (document.getElementById("status")) document.getElementById("status").textContent = ' + JSON.stringify(startupStatus),
  ).catch(() => {});
}

function showWindow() {
  const window = BrowserWindow.getAllWindows()[0] ?? createWindow();
  if (window.isMinimized()) window.restore();
  window.focus();
}

function showReminder(reminder, start, key) {
  const time = start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const notification = new Notification({
    id: createHash('sha256').update(key).digest('hex'),
    title: reminder.kind === 'calendar' ? 'Upcoming calendar event' : 'Next in your day plan',
    body: reminder.title + ' · ' + time,
  });
  activeNotifications.add(notification);
  notification.once('click', () => {
    activeNotifications.delete(notification);
    showWindow();
  });
  notification.once('close', () => activeNotifications.delete(notification));
  notification.once('failed', (_, error) => {
    activeNotifications.delete(notification);
    console.warn('Could not show a Pocket Pet notification:', error);
  });
  notification.show();
}

async function launch() {
  showWindow();
  if (!managed) return;

  runtime = createManagedBackend({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    logsPath: app.getPath('logs'),
    statePath: path.join(app.getPath('appData'), 'Pocket Pet', 'services'),
    onUnexpectedExit: (error) => dialog.showErrorBox('Pocket Pet backend stopped', error.message + '\n\n' + runtime.logFile),
  });

  try {
    api = await runtime.start((status) => {
      startupStatus = status;
      console.log(status);
      for (const window of BrowserWindow.getAllWindows()) void displayStatus(window);
    });
    if (quitting) return;
    backendReady = true;
    for (const window of BrowserWindow.getAllWindows()) void window.loadFile(rendererPath);
  } catch (error) {
    if (quitting) return;
    console.error(error);
    const logHint = existsSync(runtime.logFile) ? '\n\nSpring Boot log: ' + runtime.logFile : '';
    dialog.showErrorBox('Pocket Pet could not start', error.message + logHint);
    app.quit();
  }
}

if (managed && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  if (managed) {
    process.on('SIGINT', () => app.quit());
    process.on('SIGTERM', () => app.quit());
  }
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  app.on('before-quit', () => {
    quitting = true;
    runtime?.stop();
    reminders?.stop();
    calendars?.stop();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  void app.whenReady().then(() => {
    const calendarFile = path.join(app.getPath('appData'), 'Pocket Pet', 'calendar.env');
    let config;
    let configError;
    try {
      config = readCalendarConfig(app.isPackaged ? [calendarFile] : [path.join(app.getAppPath(), '.env'), calendarFile]);
    } catch (error) {
      configError = error.message;
    }
    calendars = createCalendarConnections({
      config, configError, file: path.join(app.getPath('userData'), 'connected-calendars.enc'),
      storage: safeStorage,
      openExternal: (url) => shell.openExternal(url),
      copyText: (text) => clipboard.writeText(text),
    });
    powerMonitor.on('resume', calendars.backgroundSync);
    if (process.platform === 'darwin') {
      const executable = path.join(path.dirname(process.execPath), 'pocket-pet-icloud');
      const readCloud = app.isPackaged && existsSync(executable) ? async (folder) => {
        const { stdout } = await runFile(executable, [folder], { timeout: 12000, maxBuffer: 64 * 1024 * 1024 });
        return JSON.parse(stdout);
      } : undefined;
      iCloud = createICloudSync({
        drive: path.join(app.getPath('home'), 'Library', 'Mobile Documents', 'com~apple~CloudDocs'),
        file: path.join(app.getPath('userData'), 'icloud-sync.json'),
        readCloud,
      });
    }
    if (process.platform === 'darwin' && app.isPackaged) {
      const executable = path.join(path.dirname(process.execPath), 'pocket-pet-calendar');
      if (existsSync(executable)) {
        macCalendar = createMacCalendar({ executable, file: path.join(app.getPath('userData'), 'mac-calendars.json') });
        powerMonitor.on('resume', macCalendar.invalidate);
      }
    }
    if (process.platform === 'darwin' && Notification.isSupported()) {
      reminders = createReminderScheduler(path.join(app.getPath('userData'), 'reminder-history.json'), showReminder);
      powerMonitor.on('resume', reminders.check);
    }
    return launch();
  });
}
