// The overlay layer's preload (src/main/overlay-view.ts): the page gets what to draw and can report what the user did
// on it. Nothing else: no invoke channel, no Labeo API, no Node. Literal channels (the sandboxed preload bundles only
// what it needs); they match src/shared/overlay.ts.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

contextBridge.exposeInMainWorld('labeoOverlay', {
  onRender: (listener: (frame: unknown) => void) => {
    const h = (_e: IpcRendererEvent, v: unknown) => listener(v);
    ipcRenderer.on('labeo-overlay:render', h);
    return () => { ipcRenderer.removeListener('labeo-overlay:render', h); };
  },
  action: (a: unknown) => { ipcRenderer.send('labeo-overlay:action', a); },
});
