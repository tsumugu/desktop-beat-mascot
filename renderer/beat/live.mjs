// Causal structure tracking. No future samples, lyrics or choreography.
const liveClamp=(x,min=0,max=1)=>Math.max(min,Math.min(max,x));
const avgVector=items=>items[0].map((_,i)=>items.reduce((s,v)=>s+v[i],0)/items.length);
const dotCos=(a,b,start,end)=>{let d=0,x=0,y=0;for(let i=start;i<end;i++){d+=a[i]*b[i];x+=a[i]**2;y+=b[i]**2}return x*y<1e-10?0:d/Math.sqrt(x*y)};
// Timbral envelope and pitch classes are normalized separately. This is an
// approximate fingerprint, not a vocal transcriber or a learned embedding.
export function spectrumFingerprint(db,rate,fftSize){
 const chroma=new Array(12).fill(0),bands=new Array(8).fill(0);
 for(let j=2;j<db.length;j++){
  const hz=j*rate/fftSize;if(hz>8000)break;
  const a=Number.isFinite(db[j])?10**(db[j]/20):0,p=a*a;
  const k=hz<120?0:hz<250?1:hz<500?2:hz<1000?3:hz<2000?4:hz<3500?5:hz<5500?6:7;
  bands[k]+=p;
  if(hz>=90&&hz<3500&&db[j]>=db[j-1]&&db[j]>=db[j+1]){
   // Estimate a peak between FFT bins, reducing chroma quantization error.
   const denom=db[j-1]-2*db[j]+db[j+1];const delta=Number.isFinite(denom)&&denom<-.001?liveClamp(.5*(db[j-1]-db[j+1])/denom,-.5,.5):0;
   const note=69+12*Math.log2((j+delta)*rate/fftSize/440);
   chroma[((Math.round(note)%12)+12)%12]+=a;
  }
 }
 const cn=chroma.reduce((a,b)=>a+b,0)||1,bn=bands.reduce((a,b)=>a+b,0)||1;
 return [...chroma.map(v=>v/cn),...bands.map(v=>Math.sqrt(v/bn))];
}
export function fingerprintSimilarity(a,b){
 const c=dotCos(a,b,0,12),t=dotCos(a,b,12,20);
 return liveClamp(.64*c+.36*t);
}
export class OnlineStructureTracker{
 constructor(){this.reset()}
 reset(){this.blocks=[];this.samples=[];this.lastSample=-Infinity;this.lastBoundary=-Infinity;this.start=null;this.novelty=0;this.repeat=0;this.match=null;this.repeatActive=false;this.repeatHits=0;this.novelHits=0;this.sections=[];this.silentSince=null;this.sectionStart=null;this.lastTime=-Infinity;}
 observe(t,vec,presence){
  if(t<this.lastTime){this.reset()}this.lastTime=t;
  if(t-this.lastSample<.09)return null;this.lastSample=t;
  if(presence<.15){if(this.silentSince===null)this.silentSince=t;if(t-this.silentSince>3){this.reset();this.silentSince=t;this.lastSample=t;this.lastTime=t;}return null}
  this.silentSince=null;this.start??=t;this.sectionStart??=t;this.samples.push(vec);
  if(this.samples.length<5)return null;
  const block={t,vec:avgVector(this.samples)};this.samples=[];this.blocks.push(block);
  if(this.blocks.length>1200)this.blocks.shift(); // approximately 10 min of features, not audio
  const n=this.blocks.length, seq=8;let event=null;
  if(n>=10){
   const recent=avgVector(this.blocks.slice(-3).map(x=>x.vec));const before=avgVector(this.blocks.slice(-10,-4).map(x=>x.vec));
   this.novelty=1-fingerprintSimilarity(recent,before);
   this.novelHits=this.novelty>.23?this.novelHits+1:0;
   if(this.novelHits>=2&&t-this.lastBoundary>6){
    this.lastBoundary=t;this.sectionStart=t;this.sections.push({t,kind:'change'});this.novelHits=0;
    event={kind:'texture',confidence:liveClamp(.45+this.novelty*.6),source:'online-structure',boundary:t};
   }
  }
  if(n>=seq*2+8){
   const current=this.blocks.slice(-seq);let best=0,matched=null;
   // Both spans must be disjoint and separated by contrasting material. A
   // continuous beat or tone by itself is not a repeated song section.
   for(let j=0;j<=n-2*seq-8;j++){
    if(current[0].t-this.blocks[j+seq-1].t<8)continue;
    let sum=0;for(let k=0;k<seq;k++)sum+=fingerprintSimilarity(current[k].vec,this.blocks[j+k].vec);
    const score=sum/seq;if(score<.84||score<=best)continue;
    const reference=avgVector(this.blocks.slice(j,j+seq).map(x=>x.vec));let contrast=0;
    const step=Math.max(1,Math.floor((n-2*seq-j)/18));
    for(let k=j+seq;k<n-seq;k+=step){if(fingerprintSimilarity(reference,this.blocks[k].vec)<.70)contrast++;if(contrast>=2)break;}
    if(contrast<2)continue;best=score;matched=this.blocks[j].t;
   }
   this.repeat=best;this.match=matched;this.repeatHits=best>.86?this.repeatHits+1:0;
   if(this.repeatHits>=2&&!this.repeatActive){
    this.repeatActive=true;this.sections.push({t,kind:'repeat',match:matched});
    if(t-this.lastBoundary>6){this.lastBoundary=t;this.sectionStart=t;event={kind:'structure',confidence:liveClamp(best*.85),source:'online-repeat',boundary:t};}
   }
   if(best<.77)this.repeatActive=false;
  }
  this.sections=this.sections.slice(-40);return event;
 }
 get label(){if(!this.blocks.length)return '音を待っています';if(this.repeatActive)return '以前のフレーズに似た区間';if(this.blocks.length<24)return '曲の文脈を蓄積中';return '新しい区間を聴いています'}
}
// Ring holds only the latest audio window. The input is user-selected local
// audio; WAV is transmitted solely to the same-origin loopback server.
export class RollingPCM{
 constructor(rate=22050,seconds=28){this.rate=rate;this.capacity=Math.round(rate*seconds);this.data=new Float32Array(this.capacity);this.reset()}
 reset(){this.count=0;this.write=0;this.total=0;this.phase=0;this.sum=0;this.samples=0;}
 append(input,sampleRate){
  if(!Number.isFinite(sampleRate)||sampleRate<this.rate)throw new Error('Unsupported capture rate');
  for(const value of input){this.sum+=Number.isFinite(value)?value:0;this.samples++;this.phase+=this.rate;if(this.phase>=sampleRate){this.phase-=sampleRate;this.data[this.write]=this.sum/this.samples;this.write=(this.write+1)%this.capacity;this.count=Math.min(this.count+1,this.capacity);this.total++;this.sum=0;this.samples=0;}}
 }
 get duration(){return this.count/this.rate}get end(){return this.total/this.rate}
 slicePCM16(start,count){
  if(!Number.isInteger(start)||!Number.isInteger(count)||count<=0||start<this.total-this.count||start+count>this.total)throw new Error('音声バッファ範囲外');
  const buffer=new ArrayBuffer(count*2),v=new DataView(buffer),origin=(this.write-(this.total-start)+this.capacity)%this.capacity;
  for(let i=0;i<count;i++){const x=liveClamp(this.data[(origin+i)%this.capacity],-1,1);v.setInt16(i*2,Math.round(x<0?x*32768:x*32767),true)}
  return buffer;
 }
 snapshot(){
  const count=this.count,buffer=new ArrayBuffer(44+count*2),v=new DataView(buffer);const tag=(off,s)=>{for(let i=0;i<s.length;i++)v.setUint8(off+i,s.charCodeAt(i))};
  tag(0,'RIFF');v.setUint32(4,36+count*2,true);tag(8,'WAVE');tag(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,this.rate,true);v.setUint32(28,this.rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);tag(36,'data');v.setUint32(40,count*2,true);
  const start=(this.write-count+this.capacity)%this.capacity;for(let i=0;i<count;i++){const x=liveClamp(this.data[(start+i)%this.capacity],-1,1);v.setInt16(44+i*2,Math.round(x<0?x*32768:x*32767),true)}
  return {wav:buffer,start:(this.total-count)/this.rate,end:this.end,duration:this.duration};
 }
}
// A result is a description of the window, not a prediction about future
// audio. Disregard both boundaries near the crop edges and stale updates.
export function interpretLiveWindow(raw,window,currentEnd){
 const lag=Math.max(0,currentEnd-window.end),inside=Math.max(0,window.duration-1.5),s=raw.segments?.find(x=>x.start<=inside&&inside<x.end);
 const candidates=(raw.segments||[]).filter(x=>x.start>=2&&x.start<=window.duration-1.5&&Number.isFinite(x.start));
 const last=candidates.at(-1),boundary=last?window.start+last.start:null;
 return {label:s?.label||null,lag,at:window.start+inside,boundary,usable:lag<=5,canReevaluate:boundary!==null&&currentEnd-boundary<=3};
}

// Vocal evidence from the existing Demucs pass. Values are not lyrics or a
// guarantee of singing: 1=estimated vocal activity, 0=estimated absence,
// null=insufficient evidence. Unknown is never treated as instrumental.
export class VocalActivityTrack {
 constructor(raw){
  if(raw?.source!=='demucs'||!Number.isFinite(raw.hop_seconds)||raw.hop_seconds<.1||raw.hop_seconds>1||!Array.isArray(raw.frames)||!raw.frames.length||raw.frames.some(x=>x!==null&&x!==0&&x!==1))throw new Error('歌唱区間データが不正です');
  this.hop=raw.hop_seconds;this.frames=raw.frames.slice();this.duration=this.hop*this.frames.length;
 }
 at(t){
  if(!Number.isFinite(t)||t<0||t>=this.duration)return {value:null,at:null,boundary:null};
  const i=Math.floor(t/this.hop),value=this.frames[i];let boundary=null;
  // Only a confirmed on/off switch, not unknown -> known.
  if(value!==null){for(let j=i;j>0&&this.frames[j]===value;j--){const before=this.frames[j-1];if(before===1-value){boundary=j*this.hop;break}if(before===null)break;if(t-j*this.hop>4)break;}}
  return {value,at:(i+.5)*this.hop,boundary};
 }
}
export function liveVocalEvidence(track,window,currentEnd,maxAge=4){
 if(!track||!window)return {value:null,lastValue:null,age:null,boundary:null};
 // Context at the edge of a source-separation window is less trustworthy.
 const inside=Math.min(track.duration,window.duration)-.5;
 const result=track.at(inside);if(result.at===null)return {value:null,lastValue:null,age:null,boundary:null};
 const at=window.start+result.at,age=Math.max(0,currentEnd-at),known=age<=maxAge&&result.value!==null;
 const boundary=result.boundary===null?null:window.start+result.boundary;
 return {value:known?result.value:null,lastValue:result.value,age,boundary:known&&boundary!==null&&currentEnd-boundary<=2.5?boundary:null};
}

// Independent on-device singing classifier. Sound Analysis reports a score
// per overlapping one-second window; its score is not a calibrated probability.
export class FastVocalTracker {
 constructor(){this.reset()}
 reset(){this.value=null;this.lastEnd=-Infinity;this.score=null;this.label='';this.onCount=0;this.offCount=0;this.boundary=null;}
 observe(result){
  if(!result||!Number.isFinite(result.end)||!Number.isFinite(result.score)||result.end<=this.lastEnd)return false;
  if(result.end-this.lastEnd>1.6){this.reset()}
  const old=this.value;this.lastEnd=result.end;this.score=liveClamp(result.score);this.label=String(result.label||'');
  if(this.score>=.20){this.onCount++;this.offCount=0;}
  else if(this.score<=.10){this.offCount++;this.onCount=0;}
  else{this.onCount=0;this.offCount=0;}
  if(this.score>=.45||this.onCount>=2)this.value=1;
  if(this.offCount>=2)this.value=0;
  if(old!==null&&this.value!==old)this.boundary=result.end;
  return true;
 }
 current(end,maxAge=1.5){
  const age=Number.isFinite(this.lastEnd)?Math.max(0,end-this.lastEnd):null,known=age!==null&&age<=maxAge&&this.value!==null;
  return {value:known?this.value:null,lastValue:this.value,age,score:this.score,label:this.label,boundary:known&&this.boundary!==null&&end-this.boundary<=1.5?this.boundary:null};
 }
}
