/* Painel "Telas" (página local do app). Só lê os monitores e grava a escolha. */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('acTelas', {
  get: () => ipcRenderer.invoke('ac:telas-get'),
  apply: cfg => ipcRenderer.invoke('ac:telas-apply', cfg),
  close: () => ipcRenderer.send('ac:telas-close'),
  onChange: cb => ipcRenderer.on('ac:telas-changed', () => cb())
});
