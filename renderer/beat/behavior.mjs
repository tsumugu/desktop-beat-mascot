// Behavior experiment: music perception -> listener state -> policy -> pose.
// All planner time is expressed in continuous beats, not frames.
const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
const ease=(x)=>{x=clamp(x);return x*x*(3-2*x)};
const lerp=(a,b,t)=>a+(b-a)*t;
const follow=(a,b,dt,tau)=>lerp(a,b,1-Math.exp(-dt/tau));
const mod=(x,m)=>((x%m)+m)%m;
const TAU=2*Math.PI;
export const LABEL={rest:'聴き入り',sway:'横ノリ',bounce:'縦ノリ',none:'なし',wave:'手振り',reach:'手を伸ばす',clap:'クラップ',fist:'拳振り',jump:'ジャンプ',cheer:'歓声',neutral:'自然',happy:'笑顔',immersed:'目を閉じる',sing:'口ずさむ'};
export const ACTIONS={
 groove:{rest:{min:4,max:8},sway:{min:8,max:16},bounce:{min:8,max:16}},
 gesture:{none:{min:4,max:8},wave:{min:4,max:8},clap:{min:4,max:8},fist:{min:4,max:8}},
 reaction:{jump:{duration:1.5,cooldown:12},cheer:{duration:1.75,cooldown:10}},
 expression:{neutral:{min:4,max:8},happy:{min:4,max:8},immersed:{min:4,max:8},sing:{min:4,max:8}}
};
const empty={presence:0,energy:0,pulse:0,backbeat:0,melody:0,accent:0,build:0,release:0};
export class Listener {
 constructor(){this.reset()}
 reset(){this.state={arousal:0,groove:0,immersion:0,anticipation:0};this.prevRelease=0;this.releaseUntil=-1;}
 tick(dt,f,beat){
  f={...empty,...f};const p=f.presence,s=this.state;
  const targets={
    arousal:p*clamp(.18+.72*f.energy+.18*f.release),
    groove:p*clamp(.10+.58*f.pulse+.20*f.backbeat+.13*f.energy),
    immersion:p*clamp(.18+.58*f.melody+.25*(1-f.energy)+(f.vocalPresence===1?.06:0)),
    anticipation:p*clamp(.15*f.pulse+.85*f.build)
  };
  for(const k of Object.keys(s))s[k]=follow(s[k],targets[k],dt,targets[k]>s[k]? (k==='anticipation'?.75:1.4):(k==='anticipation'?1.3:3.4));
  if(f.release>.65 && this.prevRelease<=.65)this.releaseUntil=beat+3;
  this.prevRelease=f.release;
  return {...s,release:beat<this.releaseUntil};
 }
}
function getScores(f,s){
 const {arousal:a,groove:g,immersion:i,anticipation:t}=s,p=f.presence;
 // Presence is an optional bias, not a gesture or action trigger.
 const voiceBias=f.vocalPresence===1?.17:f.vocalPresence===0?-.22:0;
 const instrumentalBias=f.vocalPresence===0?.07*f.backbeat:0;
 return {
   groove:{rest:clamp(.18+.85*i+.82*(1-p)-.85*g+.25*(1-f.pulse)-.15*a),sway:p*clamp(.16+.53*i+.24*g+.10*f.melody-.34*a*f.pulse),bounce:p*clamp(.04+.70*g+.35*a+.14*f.pulse-.35*i)},
   gesture:{none:clamp(.62+.33*(1-p)-.37*g-.18*a),wave:p*clamp(.14+.39*i+.30*a+.12*g-.13*f.backbeat),clap:p*clamp(.06+.42*g+.48*f.backbeat+.18*a-.22*i+instrumentalBias),fist:p*clamp(.04+.54*a+.30*f.accent+.17*f.pulse-.22*i)},
   reaction:{jump:p*clamp(.54*a+.20*t+.20*f.accent+(s.release?.36:0)),cheer:p*clamp(.56*a+.22*f.accent+.1*t+(s.release?.24:0))},
   expression:{neutral:clamp(.52+.3*(1-p)-.25*a-.18*i),happy:p*clamp(.18+.65*a+.18*g),immersed:p*clamp(.10+.75*i-.29*a),sing:p*clamp(.11+.55*f.melody+.20*a+voiceBias)}
 };
}
export const TRANSITION_LABEL={rise:'リズムが立ち上がる',melody:'メロディに移る',build:'盛り上がりの予感',release:'盛り上がりの解放',ease:'落ち着く',texture:'曲調の変化',silence:'音が途切れる',start:'曲が始まる',structure:'区間の境界',vocal_start:'歌唱の開始',vocal_end:'歌唱の終了'};
// The cue timeline is intentionally separate from the slow listener state.
// A known cue can be prepared before its exact timestamp. No lyric inference
// is claimed for mixed streaming audio.
export const CUE_GESTURES=['reach','wave','clap','fist','cheer','jump'];
export const CUE_KIND_LABEL={lyric:'歌詞',vocal:'歌唱アクセント',section:'展開',line:'歌詞の行頭',rhythm:'音響アクセント（推定）',manual:'手動'};
const CUE_PRIORITY={rhythm:1,line:2,vocal:3,lyric:4,section:5,manual:6};
export function cueTiming(event){
 const seconds=event.unit==='second', factor=seconds?.47:1;
 const profile=event.gesture==='jump'?{prepare:.62,hold:0,recover:.88}:event.gesture==='clap'?{prepare:.50,hold:.04,recover:.45}:event.gesture==='reach'?{prepare:.48,hold:.32,recover:.62}:{prepare:.42,hold:.18,recover:.56};
 return {start:event.at-profile.prepare*factor,impact:event.at,holdEnd:event.at+(event.hold??profile.hold*factor),end:event.at+(event.hold??profile.hold*factor)+profile.recover*factor,prepare:profile.prepare*factor,recover:profile.recover*factor};
}
export function cueAt(events,position){
 const active=[],future=[];
 for(const event of events){
  const timing=cueTiming(event);
  if(position<timing.start){future.push(event);continue}
  if(position>timing.end)continue;
  const weight=position<timing.impact?ease((position-timing.start)/timing.prepare):position<=timing.holdEnd?1:1-ease((position-timing.holdEnd)/timing.recover);
  active.push({...event,...timing,position,weight,phase:position<timing.impact?'prepare':position<=timing.holdEnd?'hit':'recover',remaining:Math.max(0,timing.end-position)});
 }
 // Explicit section and lyric cues outrank generic rhythmic accents.
 active.sort((a,b)=>(CUE_PRIORITY[b.kind]??0)-(CUE_PRIORITY[a.kind]??0)||b.weight-a.weight||a.at-b.at);
 future.sort((a,b)=>a.at-b.at);
 return {active:active[0]||null,next:future[0]||null};
}
function keywordGesture(word){
 const w=word.trim();
 if(/^(いつか|未来|遠く|届|夢|伸ば|光)/u.test(w))return 'reach';
 if(/^(手を|空へ|手と手|手を振)/u.test(w))return 'wave';
 if(/^(声を|叫|響)/u.test(w))return 'cheer';
 if(/^(今こそ|ここから|行こう|さあ|いま)/u.test(w))return 'fist';
 return null;
}
const stamp=(min,sec,frac='')=>Number(min)*60+Number(sec)+Number(frac?('0.'+frac):0);
// Supports ordinary line-synced LRC and enhanced word-synced LRC.
// Normal LRC never invents a timestamp for a word in the middle of a line.
export function parseLRC(text){
 const lines=[],events=[];
 const off=Number(text.match(/^\[offset:([+-]?\d+)\]/im)?.[1]||0)/1000;
 for(const raw of text.replace(/^\uFEFF/,'').split(/\r?\n/)){
  const times=[...raw.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
  if(!times.length)continue;
  const after=raw.slice(times.at(-1).index+times.at(-1)[0].length).trim();
  const lineText=after.replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g,'').trim();
  if(!lineText)continue;
  const wordTags=[...after.matchAll(/<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>([^<]*)/g)];
  const base=stamp(times[0][1],times[0][2],times[0][3]);
  for(const t of times){
   const at=Math.max(0,stamp(t[1],t[2],t[3])+off);
   lines.push({at,text:lineText});
   if(wordTags.length){
    for(const w of wordTags){
     const word=w[4].trim(),gesture=keywordGesture(word);
     if(!gesture)continue;
     const wordAt=Math.max(0,stamp(w[1],w[2],w[3])+(at-(base+off))+off);
     events.push({at:wordAt,unit:'second',gesture,text:word,kind:'lyric',precision:'word'});
    }
   }else{
    const gesture=keywordGesture(lineText);
    if(gesture)events.push({at,unit:'second',gesture,text:lineText.slice(0,20),kind:'line',precision:'line'});
   }
  }
 }
 lines.sort((a,b)=>a.at-b.at);events.sort((a,b)=>a.at-b.at);
 // When only line timestamps are available, sparse phrase-entry accents
 // complement semantic line-start gestures; no fabricated word timing.
 if(!events.length&&lines.length){
  for(let i=0;i<lines.length;i+=3)events.push({at:lines[i].at,unit:'second',gesture:'wave',text:lines[i].text.slice(0,20),kind:'line',precision:'line'});
 }
 return {lines,events:events.filter((e,i,a)=>i===0||e.at-a[i-1].at>.01)};
}
export function parseCueJSON(text){
 const parsed=JSON.parse(text);
 const list=Array.isArray(parsed)?parsed:parsed.cues;
 if(!Array.isArray(list))throw new Error('cues 配列が必要です');
 const events=list.map((e,i)=>{
  const at=e.time??e.at;
  if(typeof at!=='number'||!Number.isFinite(at)||at<0||!CUE_GESTURES.includes(e.gesture))throw new Error('Cue '+(i+1)+' の time または gesture が不正です');
  return {at,unit:'second',gesture:e.gesture,text:String(e.label??e.text??LABEL[e.gesture]).slice(0,80),kind:e.kind==='section'?'section':'lyric',precision:'annotation',...(typeof e.hold==='number'&&Number.isFinite(e.hold)?{hold:clamp(e.hold,0,2)}:{})};
 }).sort((a,b)=>a.at-b.at);
 return {lines:[],events};
}
export const DEMO_LENGTH=96;
const demoCueData=[
 [5.5,'reach','いつか','lyric'],[12,'wave','伸ばす音','vocal'],
 [19.5,'fist','ここから','lyric'],[26,'clap','フレーズの切れ目','vocal'],
 [36.5,'reach','いつか','lyric'],[41,'wave','伸ばす音','vocal'],
 [48.5,'fist','歌唱のアクセント','vocal'],[53,'clap','フレーズの切れ目','vocal'],
 [56,'jump','サビに入る','section'],[60.5,'reach','いつか','lyric'],
 [66,'clap','フレーズの切れ目','vocal'],[69.5,'cheer','歌唱のアクセント','vocal'],
 [72,'jump','落ちサビに入る','section'],[75.5,'reach','いつか','lyric'],
 [80,'jump','ラスサビに入る','section'],[84.5,'reach','いつか','lyric']
];
function demoEvent(e,offset=0){return {at:e[0]+offset,unit:'beat',gesture:e[1],text:e[2],kind:e[3],precision:'demo'}}
export function demoCues(beat,preset='auto',epoch=0){
 if(preset==='silence')return [];
 if(preset==='auto'){
  const c=Math.floor(beat/DEMO_LENGTH);
  return [c-1,c,c+1].flatMap(cycle=>demoCueData.map(e=>demoEvent(e,cycle*DEMO_LENGTH))).filter(e=>e.at>=0);
 }
 const cycle=Math.max(0,Math.floor((beat-epoch)/8));
 const patterns={
  quiet:[[1.5,'reach','いつか','lyric'],[5,'wave','伸ばす音','vocal']],
  groove:[[1.5,'fist','ここから','lyric'],[5,'clap','フレーズの切れ目','vocal']],
  melodic:[[1.5,'reach','いつか','lyric'],[5,'wave','伸ばす音','vocal']],
  build:[[1.5,'fist','歌唱のアクセント','vocal'],[5,'clap','フレーズの切れ目','vocal']],
  peak:[[1.5,'reach','いつか','lyric'],[5,'cheer','歌唱のアクセント','vocal']],
  drop:[[0,'jump','落ちサビに入る','section'],[3.5,'reach','いつか','lyric']]
 };
 const data=patterns[preset]||[];
 return [cycle-1,cycle,cycle+1].filter(n=>n>=0).flatMap(c=>data.filter(e=>!(e[3]==='section'&&c!==0)).map(e=>demoEvent(e,epoch+c*8)));
}
function blendCuePose(p,c){
 if(!c)return p;
 const w=c.weight;
 if(c.gesture==='jump'){
  // Squat during preparation, then reach the apex on the cue itself.
  const x=clamp((c.position-c.start)/c.prepare);
  const targetY=c.position<c.impact?(x<.57?lerp(0,50,ease(x/.57)):lerp(50,-265,ease((x-.57)/.43))):-265*(1-ease((c.position-c.impact)/c.recover));
  p.y=lerp(p.y,targetY,Math.max(.55,w));p.x*=1-.65*w;p.tilt*=1-.8*w;
  applyArms(p,jumpArms(ease((x-.45)/.5)),Math.min(1,w*1.4));
  p.scaleY=lerp(p.scaleY,x<.57?.95:1.02,w);if(w>.45)p.expression='cheer';
  return p;
 }
 // Beats since the hit. Short cues give one accent; a held cue keeps its own
 // trajectory running (wave = sideways, fist = vertical, clap = open/close).
 const since=(c.position-c.impact)/(c.unit==='second'?.47:1);
 applyGesture(p,c.gesture,since,w,c.gesture==='clap'?since+1:since);
 return p;
}

// Causal, lyric-free vocal-like phrase cues. This is an acoustic proxy, not a
// singing-voice classifier. A future separated vocal stem can supply the same
// inputs without changing the behavior policy.
export class VocalPhraseDetector {
 constructor(){this.reset()}
 reset(){this.smoothed=0;this.active=false;this.highSince=null;this.lowSince=null;this.phraseStart=-1;this.lastCue=-100;this.lastAttack=-100;this.sustained=false;this.phase='待機';}
 tick(t,dt,f,s){
  const activity=clamp(f.vocalActivity??0),attack=clamp(f.vocalAttack??0);
  this.smoothed=follow(this.smoothed,activity,dt,.11);
  const canCue=t-this.lastCue>=1.65&&f.presence>.2;
  const emit=(gesture,text)=>{this.lastCue=t;return {at:t+.21,unit:'second',gesture,text,kind:'rhythm',precision:'estimated'}};
  if(this.smoothed>.53){
   this.highSince??=t;this.lowSince=null;
   if(!this.active&&t-this.highSince>=.14){
    this.active=true;this.phraseStart=t;this.sustained=false;this.phase='歌い出し候補';
    if(canCue)return emit(s.arousal>.67?'fist':'reach','歌い出しらしい変化（推定）');
   }
  }else if(this.smoothed<.31){
   this.lowSince??=t;this.highSince=null;
   if(this.active&&t-this.lowSince>=.28){
    const length=t-this.phraseStart;this.active=false;this.phase='余白';this.sustained=false;
    if(canCue&&length>.85&&s.groove>.63)return emit('clap','フレーズの区切り候補');
   }
  }
  if(!this.active){this.phase='待機';return null}
  this.phase='歌唱らしい区間';
  if(attack>.70&&t-this.lastAttack>.35){
   this.lastAttack=t;
   if(canCue){this.phase='アクセント候補';return emit(s.arousal>.57?'fist':'reach','中域アクセント（推定）')}
  }
  if(!this.sustained&&t-this.phraseStart>1.25&&t-this.lastAttack>.55&&this.smoothed>.58&&canCue){
   this.sustained=true;this.phase='持続音候補';return emit('wave','伸ばす音の候補');
  }
  return null;
 }
}

const sectionKeys=['presence','energy','pulse','backbeat','melody','build','bassTone','brightness'];
const sectionWeights=[.24,.28,.16,.08,.11,.08,.025,.025];
function meanFeatures(items){
 return Object.fromEntries(sectionKeys.map(k=>[k,items.reduce((sum,f)=>sum+(f[k]??0),0)/Math.max(1,items.length)]));
}
function classifyTransition(a,b){
 if(b.presence<.15&&a.presence>.45)return 'silence';
 if(b.presence>.55&&a.presence<.2)return 'start';
 if(a.build>.42&&b.build<a.build-.18&&b.energy>a.energy+.06 || b.energy>a.energy+.28&&b.pulse>.65)return 'release';
 if(b.build>a.build+.25&&b.build>.45)return 'build';
 if(b.energy<a.energy-.24 || b.pulse<a.pulse-.22&&b.energy<a.energy-.08)return 'ease';
 if(b.melody>a.melody+.16&&b.pulse<a.pulse-.12)return 'melody';
 if(b.pulse>a.pulse+.18 || b.backbeat>a.backbeat+.2)return 'rise';
 return 'texture';
}
// Explicit boundaries are available only for the synthetic demo. Live input
// compares completed beat summaries, rejecting isolated accents.
export class SectionChangeDetector{
 constructor(){this.reset()}
 reset(){this.previousName=null;this.currentBeat=-1;this.sum={};this.count=0;this.history=[];this.last=-100;this.pending=null;}
 demo(beat,f){
  const from=this.previousName;this.previousName=f.name;
  if(!from||from===f.name)return null;
  const kind='structure';
  return {beat,kind,from,to:f.name,confidence:1,source:'demo'};
 }
 live(beat,f,confidence){
  const whole=Math.floor(beat);let result=null;
  if(whole!==this.currentBeat){
   if(this.count)this.history.push(Object.fromEntries(sectionKeys.map(k=>[k,(this.sum[k]||0)/this.count])));
   this.history=this.history.slice(-8);this.currentBeat=whole;this.count=0;this.sum={};
   // Each candidate requires two consecutive beat summaries. It is compared
   // with the immediately preceding four beats, and never with future audio.
   if(this.history.length>=6&&whole-this.last>=6){
    const prior=meanFeatures(this.history.slice(-6,-2)),recent=meanFeatures(this.history.slice(-2));
    const deviations=sectionKeys.map((k,i)=>Math.abs(recent[k]-prior[k])*sectionWeights[i]);
    const score=deviations.reduce((a,b)=>a+b,0);
    const first=this.history.at(-2),second=this.history.at(-1);
    const stable=sectionKeys.reduce((sum,k,i)=>sum+Math.abs(first[k]-second[k])*sectionWeights[i],0)<.15;
    const significantPresence=Math.abs(recent.presence-prior.presence)>.6;
    const significantEnergy=Math.abs(recent.energy-prior.energy)>.32;
    const pulseTexture=Math.abs(recent.pulse-prior.pulse)>.20&&Math.abs(recent.melody-prior.melody)>.12;
    if(stable&&(score>.15||significantPresence||significantEnergy||pulseTexture)&&(confidence>.25||significantPresence||significantEnergy)){
     result={beat:whole,kind:classifyTransition(prior,recent),confidence:clamp(.45+score*1.9),source:'live',score};
     this.last=whole;
     // Keep the new context, otherwise a step change can be reported twice.
     this.history=this.history.slice(-2);
    }
   }
  }
  for(const k of sectionKeys)this.sum[k]=(this.sum[k]||0)+(f[k]??0);
  this.count++;
  return result;
 }
}
function transitionScores(f,s,kind){
 // Keep the character's slow state, but allow current perceptual evidence
 // to influence the first action in a new musical section.
 const p=f.presence;
 const responsive={...s,
   groove:lerp(s.groove,p*clamp(.10+.58*f.pulse+.20*f.backbeat+.13*f.energy),.70),
   arousal:lerp(s.arousal,p*clamp(.18+.72*f.energy+.18*f.release),.65),
   immersion:lerp(s.immersion,p*clamp(.18+.58*f.melody+.25*(1-f.energy)+(f.vocalPresence===1?.06:0)),.65)
 };
 const scores=getScores(f,responsive);
 // The section label and kind are not action definitions. Give a small
 // preference to continuing groove when evidence remains suitable.
 return scores;
}

export class BehaviorPolicy {
 constructor(seed=21){this.seed=seed;this.reset()}
 reset(){
  this.layers={groove:{id:'rest',start:0,end:0,previous:'rest'},gesture:{id:'none',start:0,end:0,previous:'none'},expression:{id:'neutral',start:0,end:0,previous:'neutral'}};
  this.reaction=null;this.lastReaction=-100;this.reactionUsed={};this.lastBar=-1;this.lastBeat=-1;this.log=[];this.scores={};this.manual={};this.lastRelease=false;this.releasePending=false;this.lastTransition=null;this.transitionScores=null;this.transitionScoreUntil=-1;
 }
 random(){this.seed=(Math.imul(1664525,this.seed)+1013904223)>>>0;return this.seed/4294967296}
 remember(layer,id,b,reason){this.log.unshift({layer,id,beat:b,reason});this.log=this.log.slice(0,24)}
 choose(layer,beat,scores,force=null,reason='小節境界',transition=false){
  let old=this.layers[layer],id=force, best=-Infinity;
  if(!id)for(const [candidate,score] of Object.entries(scores)){
   const value=score+(candidate===old.id?(transition?.035:.07):0)+(this.random()-.5)*(transition?.015:.055);
   if(value>best){id=candidate;best=value}
  }
  const def=ACTIONS[layer][id];const duration=def.min+4*Math.floor(this.random()*(1+(def.max-def.min)/4));
  if(old.id!==id){this.layers[layer]={id,start:beat,end:beat+duration,previous:old.id,blendBeats:transition?(layer==='groove'?.55:.70):undefined};this.remember(layer,id,beat,reason)}
  else old.end=beat+duration;
 }
 trigger(id,beat,reason='反応'){
  if(this.reaction)return false;
  let impact=Math.ceil(beat+.45);
  this.reaction={id,start:impact-.55,impact,end:impact+ACTIONS.reaction[id].duration-.55};
  this.lastReaction=impact;this.reactionUsed[id]=impact;this.remember('reaction',id,impact,reason);return true;
 }
 preview(id,beat){
  if(id in ACTIONS.reaction){this.reaction=null;this.trigger(id,beat,'手動プレビュー');return}
  for(const layer of ['groove','gesture','expression'])if(id in ACTIONS[layer]){
   this.choose(layer,beat,{[id]:1},id,'手動プレビュー');this.manual[layer]=beat+8;
  }
 }
 tick(beat,f,s,confidence=1,transition=null,options={}){
  f={...empty,...f};
  this.scores=getScores(f,s);
  if(transition){
   this.lastTransition=transition;
   this.transitionScores=transitionScores(f,s,transition.kind);
   this.transitionScoreUntil=beat+1.5;
   const reason=TRANSITION_LABEL[transition.kind]||'展開変化';
   for(const layer of ['groove','gesture','expression']){
    if((this.manual[layer]??-1)>beat)continue;
    const scores={...this.transitionScores[layer]};
    if(confidence<.35&&layer==='gesture'){scores.clap*=.25;scores.fist*=.55}
    if(layer==='groove'&&f.presence>.15)scores.rest*=.12;
    const calm=f.presence<.1?{groove:'rest',gesture:'none',expression:'neutral'}[layer]:layer==='gesture'&&Math.max(scores.wave,scores.clap,scores.fist)<scores.none+.12?'none':null;
    this.choose(layer,beat,scores,calm,reason,true);
   }
   if(!options.suppressAutoReaction&&f.release>.6&&this.transitionScores.reaction.jump>.78&&transition.confidence>.6&&confidence>.42&&f.presence>.6&&f.energy>.72 && beat-(this.reactionUsed.jump??-100)>ACTIONS.reaction.jump.cooldown&&beat-this.lastReaction>8){
    this.trigger('jump',beat,reason);
   }
   if(transition.kind==='silence'&&this.reaction)this.reaction=null;
   this.lastBar=Math.floor(beat/4);
  }
  if(this.transitionScores&&beat<this.transitionScoreUntil)this.scores=this.transitionScores;
  if(this.reaction && beat>=this.reaction.end)this.reaction=null;
  const bar=Math.floor(beat/4);
  if(s.release&&!this.lastRelease)this.releasePending=true;
  this.lastRelease=s.release;
  if(!s.release)this.releasePending=false;
  if(bar!==this.lastBar){
   this.lastBar=bar;
   for(const layer of ['groove','gesture','expression']){
    if((this.manual[layer]??-1)>beat)continue;
    if(beat+0.02>=this.layers[layer].end){
     let scores={...this.scores[layer]};
     if(confidence<.35 && layer==='gesture'){scores.clap*=.25;scores.fist*=.55;}
     if(f.presence<.1){const calm={groove:'rest',gesture:'none',expression:'neutral'}[layer];this.choose(layer,beat,scores,calm,'音がない');}
     else if(layer==='gesture'){const active=Math.max(scores.wave,scores.clap,scores.fist)>scores.none+.18&&s.groove>.52;this.choose(layer,beat,scores,active?null:'none','数拍のまとまり');}
     else{if(layer==='groove'&&f.presence>.15)scores.rest*=.12;this.choose(layer,beat,scores);}
    }
   }
  }
  // A release creates a short opportunity, never a perpetual repeated reaction.
  const b=Math.floor(beat);
  if(b!==this.lastBeat){
   this.lastBeat=b;
   if(!options.suppressAutoReaction && !this.reaction && confidence>.42 && f.presence>.5 && beat-this.lastReaction>8 && (this.releasePending&&s.arousal>.62&&s.groove>.55)){
    const order=Object.entries(this.scores.reaction).sort((a,b)=>b[1]-a[1]);
    for(const [id,score] of order){
     if(score>.66 && beat-(this.reactionUsed[id]??-100)>ACTIONS.reaction[id].cooldown){
      this.trigger(id,beat,this.releasePending?'盛り上がりの解放':'強いアクセント');this.releasePending=false;break
     }
    }
   }
  }
  return this;
 }
}
// ---- Pose generation -------------------------------------------------------
// An arm is {a,e,w,f,h}: shoulder, elbow, wrist (radians, positive = away from
// the body / upward), forearm foreshortening, and the hand drawing.
const arm=(a=0,e=0,w=0,f=1,h='relax')=>({a,e,w,f,h});
// A large raise is led by the elbow instead of swinging a straight arm out sideways.
function mixArm(x,y,t){
 const lead=Math.sin(Math.pow(clamp(t),.65)*Math.PI)*clamp(Math.abs(y.a-x.a)/1.6);
 return {a:lerp(x.a,y.a,t),e:lerp(x.e,y.e,t)+1.5*lead,w:lerp(x.w,y.w,t),f:lerp(x.f,y.f,t),h:t<.5?x.h:y.h};
}
const readArm=(p,k)=>{const d=k==='L'?1:-1;return arm(p['arm'+k]*d,p['elbow'+k]*d,p['wrist'+k]*d,p['fore'+k],p['hand'+k])};
function writeArm(p,k,v){const d=k==='L'?1:-1;p['arm'+k]=v.a*d;p['elbow'+k]=v.e*d;p['wrist'+k]=v.w*d;p['fore'+k]=v.f;p['hand'+k]=v.h;}
function applyArms(p,arms,w){for(const k of ['L','R'])if(arms[k])writeArm(p,k,mixArm(readArm(p,k),arms[k],w));}
export function neutralPose(){
 const p={x:0,y:0,tilt:0,head:0,scaleY:1,expression:'neutral'};
 writeArm(p,'L',arm());writeArm(p,'R',arm());return p;
}
function groovePose(id,b,s){
 const active=.35+.65*s.groove, phase=mod(b,1), p=neutralPose();
 if(id==='sway'){
  // Weight shifts side to side; loose arms trail a little behind the torso.
  const x=Math.sin(b*TAU/4),lag=Math.sin(b*TAU/4-.55);
  Object.assign(p,{x:x*112*active,y:-(1-Math.cos(b*TAU/2))*9*active,tilt:Math.sin(b*TAU/4+.35)*.059*active,head:x*.043*active});
  writeArm(p,'L',arm(.05+lag*.13*active,.10+.08*lag*active));
  writeArm(p,'R',arm(.05-lag*.13*active,.10-.08*lag*active));
  return p;
 }
 if(id==='bounce'){
  // Down on the beat, with loose fists bobbing in front of the waist.
  const down=Math.cos(phase*TAU),v=active*(.55+.45*s.arousal);
  Object.assign(p,{x:Math.sin(b*TAU/4)*20*v,y:down*65*v,tilt:Math.sin(b*TAU/4)*.014*v,head:down*.09*v,scaleY:1-down*.018*v});
  const a=arm(.16+.03*down*v,-2.42+.15*down*v,-.10,.77,'fistBack');
  writeArm(p,'L',a);writeArm(p,'R',a);return p;
 }
 const breath=Math.sin(b*TAU/8);
 Object.assign(p,{x:breath*12,tilt:breath*.01});
 writeArm(p,'L',arm(.012*breath));writeArm(p,'R',arm(-.012*breath));return p;
}
// Arms are returned per side; a missing side keeps following the groove.
function gestureArms(id,b){
 switch(id){
  case 'wave':{ // elbow fixed, open palm swings sideways next to the face
   const swing=Math.sin(b*TAU/2),lag=Math.sin(b*TAU/2-.7);
   return {R:arm(.98-.04*swing,1.90-.29*swing,-.12*lag,.95,'open')};
  }
  case 'reach':{ // straight arm, long diagonal, other hand on the chest
   const stretch=Math.sin(clamp(b,-.5,1.5)*Math.PI/3);
   return {R:arm(2.37+.05*stretch,.12-.06*stretch,.06,1.05,'reach'),L:arm(-.06,-2.31,-.30,.93,'relax')};
  }
  case 'fist':{ // vertical piston: up on the beat, pulled down beside the head between beats
   const up=Math.pow((1+Math.cos(b*TAU))/2,1.3);
   return {L:arm(lerp(1.0,2.3,up),lerp(1.75,.35,up),0,.95,'fist')};
  }
  case 'clap':{ // both forearms in front of the chest; palms meet near the backbeat
   const c=clapClose(b),v=arm(lerp(.30,-.16,c),lerp(-2.64,-2.19,c),lerp(-.60,-1.0,c),.935,'flat');
   return {L:v,R:v};
  }
  case 'cheer':{ // both hands thrown open in a V, fingers shaking
   const shake=Math.sin(b*TAU*2);
   return {L:arm(2.02+.06*shake,.42,.14*shake,1,'open'),R:arm(2.02-.06*shake,.42,-.14*shake,1,'open')};
  }
  default:return {};
 }
}
const clapClose=b=>Math.pow((1-Math.cos(b*Math.PI))/2,2);
const jumpArms=up=>{const v=mixArm(arm(.30,.10,0,1,'fist'),arm(2.10,.85,0,.95,'fist'),up);return {L:v,R:v}};
function applyGesture(p,id,b,w,clapBeat=b){
 if(!w||id==='none')return p;
 applyArms(p,gestureArms(id,id==='clap'?clapBeat:b),w);
 if(id==='clap'){const c=clapClose(clapBeat);p.head+=.03*w*c;}
 if(id==='reach'){p.x+=34*w;p.tilt+=.034*w;p.head+=.03*w;}
 if(id==='wave')p.head+=(.035+.012*Math.sin(b*TAU/2))*w;
 if(id==='fist'){const up=(1+Math.cos(b*TAU))/2;p.y-=16*up*w;p.head+=.03*(1-up)*w;}
 if(id==='cheer'){p.head-=.03*w;if(w>.4)p.expression='cheer';}
 return p;
}
const lerpPose=(x,y,t)=>{const o={};for(const k of Object.keys(y))o[k]=typeof y[k]==='number'?lerp(x[k],y[k],t):t<.5?x[k]:y[k];for(const k of ['L','R'])writeArm(o,k,mixArm(readArm(x,k),readArm(y,k),t));return o};
export function poseAt(policy,b,s,time=0,cue=null){
 const g=policy.layers.groove,tg=ease((b-g.start)/(g.blendBeats??1.3));
 let p=lerpPose(groovePose(g.previous,b,s),groovePose(g.id,b,s),tg);
 const gest=policy.layers.gesture,t=ease((b-gest.start)/(gest.blendBeats??.8));
 p=t<1?lerpPose(applyGesture({...p},gest.previous,b,1),applyGesture({...p},gest.id,b,1),t):applyGesture(p,gest.id,b,1);
 p.head+=Math.sin(time*1.6)*.004;
 p.scaleY+=Math.sin(time*1.9)*.003;
 p.expression=policy.layers.expression.id;
 const r=policy.reaction;
 if(!cue && r && b>=r.start&&b<r.end){
   const begin=ease((b-r.start)/.21),finish=ease((r.end-b)/.27),weight=Math.min(begin,finish);
   if(r.id==='jump'){
    const y=b<r.impact ? (b<r.impact-.19?35*ease((b-r.start)/.36):lerp(35,-250,ease((b-(r.impact-.19))/.19))) : -250*(1-ease((b-r.impact)/.84));
    p.y=lerp(p.y,y,weight);p.x*=1-.6*weight;p.tilt*=1-.8*weight;
    p.scaleY=lerp(p.scaleY,b<r.impact-.19?.94:1.025,weight);
    applyArms(p,jumpArms(ease((b-(r.impact-.26))/.26)),weight);
   }else applyGesture(p,'cheer',b-r.impact,weight);
   p.expression='cheer';
 }
 return blendCuePose(p,cue);
}
export const SCENES={
 quiet:{presence:1,energy:.16,pulse:.33,backbeat:.18,melody:.93,accent:.2,build:0,release:0,bpm:88},
 groove:{presence:1,energy:.51,pulse:.88,backbeat:.92,melody:.5,accent:.5,build:0,release:0,bpm:112},
 melodic:{presence:1,energy:.63,pulse:.56,backbeat:.2,melody:.91,accent:.38,build:.1,release:0,bpm:112},
 build:{presence:1,energy:.73,pulse:.82,backbeat:.48,melody:.65,accent:.65,build:1,release:0,bpm:122},
 peak:{presence:1,energy:.98,pulse:.99,backbeat:.74,melody:.25,accent:.91,build:0,release:1,bpm:122},
 drop:{presence:1,energy:.27,pulse:.42,backbeat:.15,melody:.94,accent:.30,build:0,release:0,bpm:122},
 silence:{...empty,bpm:100}
};
export function demoAt(beat,preset){
 if(preset!=='auto')return {...SCENES[preset],name:preset};
 const b=mod(beat,DEMO_LENGTH);
 const name=b<16?'quiet':b<32?'groove':b<44?'melodic':b<56?'build':b<72?'peak':b<80?'drop':b<88?'peak':'quiet';
 return {...SCENES[name],name,release:name==='peak'&&(b<59||b>=80&&b<83)?1:0};
}
// A provisional causal tracker. It estimates the pulse, not musical structure.
export class PulseClock{
 constructor(){this.reset()}
 reset(){this.period=.5;this.beat=0;this.confidence=0;this.lastOnset=null;this.intervals=[];this.elapsed=0}
 tick(dt){this.elapsed+=dt;this.beat+=dt/this.period;this.confidence=Math.max(0,this.confidence-(this.lastOnset==null||this.elapsed-this.lastOnset>2?.23:.012)*dt);return this.beat}
 onset(){
   const t=this.elapsed;
   if(this.lastOnset!==null){
     const iv=t-this.lastOnset;
     if(iv<.19)return;
     if(iv<1.7){
      this.intervals.push(iv);if(this.intervals.length>14)this.intervals.shift();
      let best=this.period,bestScore=-1;
      for(let bpm=66;bpm<=180;bpm+=1){
       const p=60/bpm;let score=0;
       for(const d of this.intervals){
        const ratio=d/p;
        const mult=[.5,1,2,3,4].reduce((a,b)=>Math.abs(ratio-a)<Math.abs(ratio-b)?a:b);
        const error=ratio-mult;
        score+=Math.exp(-error*error*80)*(mult===1?1:mult===.5?.6:.77);
       }
       score+=.18*Math.exp(-Math.pow((p-this.period)/.2,2));
       if(score>bestScore){bestScore=score;best=p}
      }
      const match=clamp(bestScore/Math.max(1,this.intervals.length));
      if(this.intervals.length>=3){
       this.period=lerp(this.period,best,this.confidence>.5?.13:.32);
       this.confidence=lerp(this.confidence,match,.16);
      }
     }
   }
   this.lastOnset=t;
   // Phase correction as a rate adjustment, never step back a whole beat.
   const d=Math.round(this.beat)-this.beat;
   if(Math.abs(d)<.38||this.confidence<.25)this.beat+=d*.25;
 }
}
