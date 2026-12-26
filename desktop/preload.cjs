const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('voicesubsepDesktop', Object.freeze({
  appVersion: () => ipcRenderer.invoke('desktop:version'),
  listFonts: () => ipcRenderer.invoke('desktop:list-fonts'),
  saveDocumentPdf: request => ipcRenderer.invoke('desktop:save-document-pdf', request),
  importMedia: file => {
    const filePath = webUtils.getPathForFile(file);
    if (!filePath) return Promise.resolve(null);
    return ipcRenderer.invoke('desktop:import-media', { path: filePath, size: file.size, lastModified: file.lastModified });
  },
  rememberMedia: (file, request) => {
    // Never accept a filesystem path from renderer JSON or expose it back.
    const filePath = webUtils.getPathForFile(file);
    if (!filePath) return Promise.resolve({ remembered: false });
    return ipcRenderer.invoke('desktop:remember-media', { projectId: request?.projectId, identity: request?.identity, mediaId: request?.mediaId, path: filePath });
  },
  restoreMedia: request => ipcRenderer.invoke('desktop:restore-media', { projectId: request?.projectId, identity: request?.identity, operationId: request?.operationId }),
  onMediaRestoreProgress: callback => {
    const handler = (_event, progress) => callback(progress);
    ipcRenderer.on('desktop:restore-progress', handler);
    return () => ipcRenderer.removeListener('desktop:restore-progress', handler);
  },
  cancelMediaRestore: operationId => ipcRenderer.invoke('desktop:cancel-media-restore', operationId),
  updateStatus: () => ipcRenderer.invoke('desktop:update-status'),
  setAutoUpdateCheck: enabled => ipcRenderer.invoke('desktop:update-auto-check', enabled),
  checkUpdate: () => ipcRenderer.invoke('desktop:update-check'),
  downloadUpdate: () => ipcRenderer.invoke('desktop:update-download'),
  installUpdate: () => ipcRenderer.invoke('desktop:update-install'),
  onUpdateStatus: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('상태 수신 함수가 필요합니다.');
    const handler = (_event, status) => callback(status);
    ipcRenderer.on('desktop:update-status-changed', handler);
    return () => ipcRenderer.removeListener('desktop:update-status-changed', handler);
  },
}));
