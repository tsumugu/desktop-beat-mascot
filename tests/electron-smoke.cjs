// Run only as an explicit developer smoke test on a desktop:
// node scripts/build-beat.cjs && electron tests/electron-smoke.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(),'desktop-mascot-smoke-'));
app.setPath('userData', path.join(dir,'userData'));
process.env.DESKTOP_MASCOT_ANALYSIS_DIR = path.join(dir,'no-backend');
require('../main.js');

const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn, label, ms=12000){
 const deadline=Date.now()+ms;
 let result;
 while(Date.now()<deadline){try{result=await fn();if(result)return result;}catch{}await delay(120);}
 throw new Error('Timed out: '+label);
}
app.whenReady().then(async()=>{
 try{
  const win=await until(()=>BrowserWindow.getAllWindows().find(w=>!w.isDestroyed()),'window');
  const js=(code,userGesture=false)=>win.webContents.executeJavaScript(code,userGesture);
  await until(()=>js("document.querySelectorAll('#previews button').length===12 && !!window.mascot && !document.getElementById('miniWindow').hidden"),'renderer and native controls');
  await until(()=>js("document.getElementById('mascot').getContext('2d').getImageData(5,5,1,1).data[3]===255"),'rendered canvas');
  // Create a locally generated PCM diagnostic signal; no music, camera,
  // microphone, or OS permissions are needed for this renderer smoke test.
  await js(`(() => {
    const rate=8000,n=rate*18,buf=new ArrayBuffer(44+n*2),v=new DataView(buf);
    function str(off,s){for(let i=0;i<s.length;i++)v.setUint8(off+i,s.charCodeAt(i));}
    str(0,'RIFF');v.setUint32(4,36+n*2,true);str(8,'WAVE');str(12,'fmt ');v.setUint32(16,16,true);
    v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);
    v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,'data');v.setUint32(40,n*2,true);
    for(let i=0;i<n;i++)v.setInt16(44+i*2,Math.sin(2*Math.PI*150*i/rate)*Math.exp(-15*(i/rate%0.5))*600,true);
    const data=new DataTransfer();data.items.add(new File([buf],'qa-pulse.wav',{type:'audio/wav'}));
    const input=document.getElementById('file');input.files=data.files;input.dispatchEvent(new Event('change'));
    return true;
  })()`,true);
  await until(()=>js("document.getElementById('player').currentTime>0.3 && !document.getElementById('player').paused"),'local audio playback');
  const before=await js("document.getElementById('player').currentTime");
  await js("document.getElementById('miniWindow').click()",true);
  await until(()=>js("document.documentElement.hasAttribute('data-compact')"),'native compact mode');
  assert.equal(win.getBounds().width,340);assert.equal(win.isAlwaysOnTop(),true);
  await until(()=>js("document.getElementById('mascot').getContext('2d').getImageData(5,70,1,1).data[3]===0"),'transparent compact canvas');
  await until(()=>js("document.getElementById('player').currentTime>"+before),'audio continues while compact');
  await js("document.getElementById('miniWindow').click()",true);
  await until(()=>js("!document.documentElement.hasAttribute('data-compact')"),'restored controls');
  assert.equal(win.isAlwaysOnTop(),false);
  console.log('Electron renderer, diagnostic audio, transparent always-on-top mini mode and continuous playback passed.');
  app.quit();
 }catch(err){console.error(err);app.exit(1);}
});
