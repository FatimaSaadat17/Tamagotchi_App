const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pet', {
  chat: (message) => ipcRenderer.invoke('pet:chat', message),
  createChatThread: () => ipcRenderer.invoke('pet:create-chat-thread'),
  chatHistory: (id) => ipcRenderer.invoke('pet:chat-history', id),
  sendChatMessage: (id, message, context) => ipcRenderer.invoke('pet:send-chat-message', id, message, context),
  dayPlan: (request) => ipcRenderer.invoke('pet:day-plan', request),
  syncReminders: (reminders) => ipcRenderer.send('pet:sync-reminders', reminders),
  syncICloud: (action, input) => ipcRenderer.invoke('icloud:sync', action, input),
  calendars: {
    list: () => ipcRenderer.invoke('calendars:list'),
    connect: (provider) => ipcRenderer.invoke('calendars:connect', provider),
    cancelConnect: () => ipcRenderer.invoke('calendars:cancelConnect'),
    signInStatus: () => ipcRenderer.invoke('calendars:signInStatus'),
    openSignIn: () => ipcRenderer.invoke('calendars:openSignIn'),
    copySignIn: () => ipcRenderer.invoke('calendars:copySignIn'),
    disconnect: (provider) => ipcRenderer.invoke('calendars:disconnect', provider),
    sync: (provider) => ipcRenderer.invoke('calendars:sync', provider),
  },
  macCalendar: {
    choices: () => ipcRenderer.invoke('mac-calendar:choices'),
    select: (ids) => ipcRenderer.invoke('mac-calendar:select', ids),
    events: (request) => ipcRenderer.invoke('mac-calendar:events', request),
    openAccounts: () => ipcRenderer.invoke('mac-calendar:openAccounts'),
    openPrivacy: () => ipcRenderer.invoke('mac-calendar:openPrivacy'),
  },
});
