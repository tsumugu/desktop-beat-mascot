// Music structure is evidence, never an action script. All times in seconds.
export const SECTION_LABELS={start:'開始',end:'終了',intro:'イントロ',outro:'アウトロ',verse:'ヴァース',chorus:'サビ',bridge:'ブリッジ',break:'ブレイク',inst:'間奏',solo:'ソロ',section:'区間',chorus_candidate:'サビ候補'};
const validTime=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
function orderedTimes(list){return Array.isArray(list)?[...new Set(list.filter(validTime))].sort((a,b)=>a-b):[]}
function binaryLast(list,t,key=x=>x){let lo=0,hi=list.length;while(lo<hi){const mid=(lo+hi)>>1;if(key(list[mid])<=t)lo=mid+1;else hi=mid;}return lo-1}
export class MusicStructure {
 constructor(raw,duration=Infinity,source='allin1'){
  if(!raw||!Array.isArray(raw.segments))throw new Error('区間情報 segments がありません');
  this.source=source;this.bpm=validTime(raw.bpm)&&raw.bpm>0?raw.bpm:120;this.beats=orderedTimes(raw.beats);this.downbeats=orderedTimes(raw.downbeats);
  this.meter=Number.isInteger(raw.meter)&&raw.meter>=2&&raw.meter<=12?raw.meter:4;
  this.segments=raw.segments.filter(s=>validTime(s.start)&&validTime(s.end)&&s.start<s.end).map(s=>({...s,start:s.start,end:Math.min(s.end,duration),label:String(s.label||'section')})).filter(s=>s.end>s.start).sort((a,b)=>a.start-b.start);
  if(!this.segments.length)throw new Error('有効な区間がありません');
  this.duration=Number.isFinite(duration)?duration:this.segments.at(-1).end;
  this.segments=this.segments.map((s,i)=>({...s,index:i,end:Math.min(s.end,this.segments[i+1]?.start??s.end)})).filter(s=>s.end>s.start);
 }
 beatAt(t){
  const beats=this.beats,period=60/this.bpm;
  if(beats.length<2)return Math.max(0,t/period);
  const i=binaryLast(beats,t);
  if(i<0)return Math.max(0,(t-beats[0])/Math.max(.01,beats[1]-beats[0]));
  if(i===beats.length-1)return i+Math.max(0,t-beats[i])/Math.max(.01,beats[i]-beats[i-1]);
  return i+(t-beats[i])/(beats[i+1]-beats[i]);
 }
 sectionAt(t){const i=binaryLast(this.segments,t,s=>s.start);return i>=0&&t<this.segments[i].end?this.segments[i]:null}
 contextAt(t){
  const current=this.sectionAt(t);const index=current?this.segments.indexOf(current):binaryLast(this.segments,t,s=>s.start);
  const next=this.segments[index+1]||null;
  return {current,next,untilNext:next?Math.max(0,next.start-t):Infinity,beat:this.beatAt(t),source:this.source};
 }
 barAt(t){
  const i=binaryLast(this.downbeats,t);
  if(i>=0)return {bar:i+1,beat:Math.max(0,Math.floor(this.beatAt(t)-this.beatAt(this.downbeats[i])+1e-5))};
  const b=Math.floor(this.beatAt(t));return {bar:Math.floor(b/this.meter)+1,beat:b%this.meter};
 }
 label(section){return section?SECTION_LABELS[section.label]||section.label:'区間外'}
 // Model boundaries may be annotated with audio evidence from the local
 // feature pass. No segment label appears in the action score.
 addProfiles(acoustic){
  for(const s of this.segments){
   const overlaps=acoustic.segments.filter(a=>a.profile&&Math.min(a.end,s.end)>Math.max(a.start,s.start));
   if(!overlaps.length)continue;
   let w=0,tot={energy:0,pulse:0,melody:0,backbeat:0};
   for(const a of overlaps){const weight=Math.min(a.end,s.end)-Math.max(a.start,s.start);w+=weight;for(const k of Object.keys(tot))tot[k]+=(a.profile[k]??0)*weight;}
   s.profile=Object.fromEntries(Object.entries(tot).map(([k,v])=>[k,v/w]));
  }
 }
}
// This function is pure, and serializable for the browser's Web Worker.
// Coarse structural segmentation, not a trained verse/chorus classifier.
export function analyzePCM(pcm,sr){
 const N=1024,H=512,hop=H/sr, duration=pcm.length/sr;
 const re=new Float64Array(N),im=new Float64Array(N),last=new Float64Array(N/2),window=new Float64Array(N),rev=new Uint16Array(N);
 const cos=new Float64Array(N/2),sin=new Float64Array(N/2);
 for(let i=0;i<N;i++){window[i]=.5-.5*Math.cos(2*Math.PI*i/(N-1));let x=i,y=0;for(let j=0;j<10;j++){y=(y<<1)|(x&1);x>>=1}rev[i]=y}
 for(let i=0;i<N/2;i++){cos[i]=Math.cos(-2*Math.PI*i/N);sin[i]=Math.sin(-2*Math.PI*i/N)}
 const frames=[],fluxes=[];let maxRms=.001;
 for(let off=0;off<pcm.length;off+=H){
  let total=0;
  for(let j=0;j<N;j++){const x=pcm[off+j]||0;total+=x*x;re[rev[j]]=x*window[j];im[rev[j]]=0}
  const rms=Math.sqrt(total/N);maxRms=Math.max(maxRms,rms);
  for(let len=2;len<=N;len*=2){const half=len>>1,step=N/len;for(let i=0;i<N;i+=len)for(let j=0;j<half;j++){const k=j*step,a=i+j,b=a+half,tr=cos[k]*re[b]-sin[k]*im[b],ti=sin[k]*re[b]+cos[k]*im[b];re[b]=re[a]-tr;im[b]=im[a]-ti;re[a]+=tr;im[a]+=ti}}
  const chroma=new Float64Array(12),bands=new Float64Array(6);let flux=0,pow=0;
  for(let j=2;j<N/2;j++){
   const hz=j*sr/N,a=Math.hypot(re[j],im[j])/N,log=Math.log1p(100*a),v=a*a;
   flux+=Math.max(0,log-last[j]);last[j]=log;pow+=v;
   const band=hz<150?0:hz<320?1:hz<700?2:hz<1400?3:hz<2800?4:5;bands[band]+=v;
   if(hz>=80&&hz<3500){const m=69+12*Math.log2(hz/440);chroma[((Math.round(m)%12)+12)%12]+=Math.sqrt(a)}
  }
  const cn=chroma.reduce((a,b)=>a+b,0)||1,bn=bands.reduce((a,b)=>a+b,0)||1;
  frames.push({t:off/sr,rms,chroma:Array.from(chroma,x=>x/cn),bands:Array.from(bands,x=>Math.sqrt(x/bn)),flux:flux/N});
  fluxes.push(flux/N);
 }
 const avg=fluxes.reduce((a,b)=>a+b,0)/Math.max(1,fluxes.length);
 const env=fluxes.map((v,i)=>Math.max(0,v-avg*.70));
 let best=-Infinity,lag=Math.round(.5/hop);
 function ac(l){let a=0,b=0,c=0;for(let i=l;i<env.length;i++){const v=env[i],w=env[i-l];a+=v*w;b+=v*v;c+=w*w}return a/Math.sqrt(b*c+1e-9)}
 for(let l=Math.max(2,Math.round(.34/hop));l<=Math.round(.92/hop);l++){
  const p=l*hop,bpm=60/p,score=ac(l)+.32*ac(l*2)+.12*ac(l*3)-.06*Math.abs(Math.log(bpm/115));
  if(score>best){best=score;lag=l}
 }
 const period=lag*hop,bpm=60/period;
 // Pick the most plausible phase over the whole novelty envelope.
 let phase=0,phaseScore=-1;
 for(let j=0;j<lag;j++){let score=0;for(let i=j;i<env.length;i+=lag)score+=env[i]+.35*(env[i-1]||0)+.35*(env[i+1]||0);if(score>phaseScore){phaseScore=score;phase=j}}
 const beats=[];for(let t=phase*hop;t<duration;t+=period)beats.push(t);
 let down=0,bestDown=-1;
 for(let j=0;j<4;j++){let score=0,n=0;for(let i=j;i<beats.length;i+=4){const f=frames[Math.min(frames.length-1,Math.round(beats[i]/hop))];score+=(f?.bands[0]||0)*(f?.rms||0)+2*(f?.flux||0);n++;}score/=Math.max(1,n);if(score>bestDown){bestDown=score;down=j}}
 const downbeats=beats.filter((_,i)=>i%4===down);
 // Compare 2-beat blocks. Repetition is measured across the whole song.
 const blockSize=Math.max(.75,period*2), origin=beats[0]||0,blocks=[];
 for(let start=0;start<duration;start+=blockSize){
  const items=frames.slice(Math.floor(start/hop),Math.min(frames.length,Math.ceil((start+blockSize)/hop)));
  if(!items.length)continue;
  const d=new Array(18).fill(0);let energy=0,activity=0;
  for(const f of items){for(let k=0;k<12;k++)d[k]+=f.chroma[k];for(let k=0;k<6;k++)d[12+k]+=f.bands[k];energy+=f.rms;activity+=f.flux}
  const n=items.length;blocks.push({start,end:Math.min(duration,start+blockSize),vec:d.map(v=>v/n),energy:energy/n/maxRms,flux:activity/n});
 }
 const B=blocks.length,similarity=(a,b)=>{
  let dot=0,x=0,y=0,td=0;for(let k=0;k<12;k++){dot+=a.vec[k]*b.vec[k];x+=a.vec[k]**2;y+=b.vec[k]**2}
  for(let k=12;k<18;k++)td+=Math.abs(a.vec[k]-b.vec[k]);
  return Math.max(0,.57*dot/Math.sqrt(x*y+1e-9)+.30*(1-td/2.5)+.13*(1-Math.abs(a.energy-b.energy)));
 };
 const sim=Array.from({length:B},()=>new Float32Array(B));
 for(let i=0;i<B;i++)for(let j=i;j<B;j++){const s=similarity(blocks[i],blocks[j]);sim[i][j]=sim[j][i]=s}
 const novelty=new Float32Array(B),k=4;
 for(let i=k;i<B-k;i++){
  let within=0,cross=0,n=0;for(let a=1;a<=k;a++)for(let b=1;b<=k;b++){within+=(sim[i-a][i-b]+sim[i+a-1][i+b-1])/2;cross+=sim[i-a][i+b-1];n++}
  novelty[i]=Math.max(0,(within-cross)/n);
 }
 let mean=0;for(const v of novelty)mean+=v;mean/=Math.max(1,B);let variance=0;for(const v of novelty)variance+=(v-mean)**2;variance/=Math.max(1,B);
 const threshold=Math.max(.035,mean+Math.sqrt(variance)*.65);
 let candidates=[];for(let i=k;i<B-k;i++){if(novelty[i]<threshold)continue;let max=true;for(let j=Math.max(k,i-2);j<=Math.min(B-k-1,i+2);j++){if(novelty[j]>novelty[i])max=false}if(max)candidates.push(i)}
 candidates.sort((a,b)=>novelty[b]-novelty[a]);
 const minGap=4,chosen=[];for(const i of candidates){if(chosen.every(j=>Math.abs(j-i)>=minGap)&&i>=minGap&&i<=B-minGap)chosen.push(i)}
 chosen.sort((a,b)=>a-b);const cuts=[0,...chosen,B],segments=[];
 const maxFlux=Math.max(.0001,...blocks.map(b=>b.flux));
 for(let i=0;i<cuts.length-1;i++){
  const a=cuts[i],b=cuts[i+1],part=blocks.slice(a,b);if(!part.length)continue;
  const energy=part.reduce((s,x)=>s+x.energy,0)/part.length,pulse=part.reduce((s,x)=>s+x.flux,0)/part.length/maxFlux;
  let recurrence=0;
  for(let j=0;j<B-(b-a)+1;j++){if(j<b&&j+(b-a)>a)continue;let d=0;for(let n=0;n<b-a;n++)d+=sim[a+n][j+n];recurrence=Math.max(recurrence,d/(b-a))}
  const melody=part.reduce((s,x)=>s+x.vec.slice(0,12).reduce((m,v)=>Math.max(m,v),0),0)/part.length;
  const label=recurrence>.87&&energy>.38&&pulse>.32&&part.length>=4?'chorus_candidate':'section';
  segments.push({start:part[0].start,end:part.at(-1).end,label,novelty:novelty[a]||0,recurrence,profile:{energy:Math.min(1,energy*1.7),pulse:Math.min(1,pulse*1.25),melody:Math.min(1,melody*3.4),backbeat:Math.min(1,pulse*.75)}});
 }
 if(segments.length)segments.at(-1).end=duration;
 return {bpm,beats,downbeats,segments,meter:4,duration,source:'acoustic',rhythmConfidence:Math.max(0,Math.min(1,best))};
}
