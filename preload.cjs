const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld("studio",{generate:prompt=>ipcRenderer.invoke("generate",prompt)});
