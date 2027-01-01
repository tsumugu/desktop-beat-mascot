const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

const root = path.resolve(__dirname, '..');
execFileSync(process.execPath, [path.join(root, 'scripts/build-beat.cjs')]);
const html = fs.readFileSync(path.join(root, 'renderer/dist/desktop-beat-mascot-prototype.html'), 'utf8');
const files = JSON.parse(fs.readFileSync(path.join(root, 'renderer/beat/asset-files.json')));
for (const name of files) {
  const b64 = fs.readFileSync(path.join(root, 'assets/parts', name)).toString('base64');
  assert(html.includes('"'+name+'":"data:image/png;base64,'+b64+'"'), 'missing asset: '+name);
}
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m => m[1]);
assert.equal(scripts.length, 2);
for (const script of scripts) assert(html.includes("'sha256-"+crypto.createHash('sha256').update(script).digest('base64')+"'"));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mascot-test-'));
try {
  for (const [i, script] of scripts.entries()) {
    const p = path.join(dir, i+'.mjs');
    fs.writeFileSync(p, script); execFileSync(process.execPath, ['--check', p]);
  }
  // Exercise the actual main-process handlers against Electron's window contract.
  process.env.DESKTOP_MASCOT_ANALYSIS_DIR = dir;
  const app = new EventEmitter();
  app.whenReady = () => Promise.resolve();
  app.quit = () => {};
  const ipcMain = new EventEmitter();
  const handlers = new Map();
  ipcMain.handle = (name, fn) => handlers.set(name, fn);
  let win, displayHandler;
  class Window extends EventEmitter {
    constructor(options) {
      super(); win = this; this.bounds = {x: options.x,y:options.y,width:options.width,height:options.height};
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = { url: '' };
      this.webContents.setWindowOpenHandler = fn => { this.windowOpen = fn; };
      this.loads = 0;
      assert.equal(options.webPreferences.nodeIntegration, false);
      assert.equal(options.webPreferences.contextIsolation, true);
      assert.equal(options.webPreferences.sandbox, true);
      assert.equal(options.transparent, true);
    }
    isDestroyed() { return false; }
    getBounds() { return {...this.bounds}; }
    setBounds(bounds) { this.bounds = {...bounds}; }
    setIgnoreMouseEvents(value) { this.ignores = value; }
    setAlwaysOnTop(value) { this.onTop = value; }
    setVisibleOnAllWorkspaces(value) { this.allWorkspaces = value; }
    setSkipTaskbar() {}
    show() {}
    focus() {}
    getPosition() { return [this.bounds.x,this.bounds.y]; }
    setPosition(x,y) { Object.assign(this.bounds,{x,y}); }
    async loadURL(url) { this.loads++; this.webContents.mainFrame.url = url; }
    static getAllWindows() { return win ? [win] : []; }
  }
  const display = {workArea:{x:0,y:0,width:1440,height:900}};
  const fakeElectron = {
    app, ipcMain, BrowserWindow:Window,
    screen:{getDisplayMatching:()=>display,getPrimaryDisplay:()=>display},
    session:{defaultSession:{setDisplayMediaRequestHandler(fn){displayHandler=fn;}}},
    desktopCapturer:{async getSources(){return [{id:'screen:1'}];}}
  };
  const originalLoad = Module._load;
  Module._load = function(name, ...args) { return name === 'electron' ? fakeElectron : originalLoad.call(this,name,...args); };
  try { require(path.join(root, 'main.js')); } finally { Module._load = originalLoad; }
  setImmediate(async () => {
    try {
      assert(win.webContents.mainFrame.url.startsWith('file:'));
      const initial=win.getBounds(), event={sender:win.webContents,senderFrame:win.webContents.mainFrame};
      assert.throws(()=>handlers.get('set-compact')({},true),/Untrusted/);
      assert.equal(handlers.get('set-compact')(event,true).compact,true);
      assert.equal(win.bounds.width,340); assert.equal(win.onTop,true);
      assert.equal(win.allWorkspaces,true);
      ipcMain.emit('set-ignore-mouse',event,true);assert.equal(win.ignores,true);
      const x=win.bounds.x;
      ipcMain.emit('move-window-by',event,{dx:-12,dy:5});assert.equal(win.bounds.x,x-12);
      assert.equal(handlers.get('set-compact')(event,false).compact,false);
      assert.deepEqual(win.getBounds(),initial);assert.equal(win.onTop,false);
      assert.equal(win.loads,1,'switching to mini must not reload the renderer');
      const capture = request => new Promise(resolve => displayHandler(request,resolve));
      assert.deepEqual(await capture({frame:win.webContents.mainFrame,userGesture:false,audioRequested:true,videoRequested:true}),{});
      assert.deepEqual(await capture({frame:{url:win.webContents.mainFrame.url},userGesture:true,audioRequested:true,videoRequested:true}),{});
      assert.deepEqual(await capture({frame:win.webContents.mainFrame,userGesture:true,audioRequested:true,videoRequested:true}),{video:{id:'screen:1'},audio:'loopback'});
      console.log('Build, asset hashes, script syntax, trusted IPC, non-reloading mini window and display-capture contract passed.');
    } catch (error) { console.error(error);process.exitCode=1; }
    finally{fs.rmSync(dir,{recursive:true,force:true});}
  });
} catch(err){fs.rmSync(dir,{recursive:true,force:true});throw err;}
