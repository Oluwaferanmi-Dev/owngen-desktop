const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
let busy = false;
let worker;
app.whenReady().then(() => {
  const win = new BrowserWindow({width:960,height:700,autoHideMenuBar:true,
    webPreferences:{preload:path.join(__dirname,"preload.cjs"),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
  win.webContents.on("will-navigate", e=>e.preventDefault());
  ipcMain.handle("generate", async (event, prompt) => {
    if(event.senderFrame !== win.webContents.mainFrame || typeof prompt !== "string" || !prompt.trim() || prompt.length>1500) throw Error("Enter a prompt up to 1,500 characters.");
    if(busy) throw Error("Generation is already running.");
    busy=true;
    try {
      const root=path.dirname(process.execPath);
      const folder=path.join(app.getPath("pictures"),"OwnGen");
      await fs.mkdir(folder,{recursive:true});
      const output=path.join(folder,randomUUID()+".png");
      await new Promise((resolve,reject)=>{
        worker=execFile(path.join(root,"runtime","python.exe"),[path.join(__dirname,"engine.py"),output],{
          cwd:root,windowsHide:true,env:{...process.env,HF_HUB_OFFLINE:"1",TRANSFORMERS_OFFLINE:"1",HF_HUB_DISABLE_TELEMETRY:"1",PYTHONIOENCODING:"utf-8"}
        },(error,stdout)=>error?reject(Error(stdout.trim() || "Generation failed. Run Setup.cmd and check the NVIDIA driver.")):resolve());
        worker.stdin.on("error",()=>{});
        worker.stdin.end(prompt);
      });
      return {path:output,src:"data:image/png;base64,"+await fs.readFile(output,"base64")};
    } finally {worker=null;busy=false;}
  });
  win.loadFile(path.join(__dirname,"index.html"));
});
app.on("window-all-closed",()=>app.quit());
app.on("before-quit",()=>worker?.kill());
