import React,{useState} from "react";
import {createRoot} from "react-dom/client";
type Result={src:string,path:string};
declare global { interface Window {studio:{generate(prompt:string):Promise<Result>}} }
function Studio(){
  const [prompt,edit]=useState(""), [busy,setBusy]=useState(false), [error,setError]=useState("");
  const [result,setResult]=useState<Result>();
  async function submit(e:React.FormEvent){
    e.preventDefault();if(!prompt.trim() || busy)return;
    setBusy(true);setError("");
    try{setResult(await window.studio.generate(prompt));}
    catch(err){setError(String(err).replace(/^.*?Error: Error: /,""));}
    finally{setBusy(false);}
  }
  return <><header>OwnGen <small>Desktop studio</small></header><main><form onSubmit={submit}><h1>Create an image</h1><label htmlFor="prompt">Prompt</label><textarea id="prompt" maxLength={1500} value={prompt} onChange={e=>edit(e.target.value)} placeholder="Warm evening light on a Lagos street…"/><p>Stable Diffusion 1.5 · 512 × 512</p><button disabled={busy||!prompt.trim()}>Generate image</button><p role="status">{busy?"Generating on your GPU…":error}</p></form><section>{result?<><img src={result.src} alt="Generated image"/><p>Saved to {result.path}</p></>:<p>Your image will appear here.</p>}</section></main></>;
}
createRoot(document.getElementById("root")!).render(<Studio/>);
