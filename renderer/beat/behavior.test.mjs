import assert from 'node:assert/strict';
import {Listener,BehaviorPolicy,poseAt,demoAt,SCENES,PulseClock,ACTIONS,SectionChangeDetector,demoCues,cueAt,cueTiming,parseLRC,parseCueJSON,VocalPhraseDetector} from './behavior.mjs';
const l=new Listener(),p=new BehaviorPolicy(),sc=new SectionChangeDetector();
let beat=0,t=0,visited=new Set(),sceneEvents=[],cueHits=[],lastHit='';
for(let i=0;i<60*65;i++){
 const prev=demoAt(beat,'auto');beat+=prev.bpm/60/60;t+=1/60;
 const f=demoAt(beat,'auto'),s=l.tick(1/60,f,beat),event=sc.demo(beat,f),c=cueAt(demoCues(beat),beat).active;
 p.tick(beat,f,s,1,event,{suppressAutoReaction:true});
 const pose=poseAt(p,beat,s,t,c);
 for(const v of Object.values(pose))if(typeof v==='number')assert(Number.isFinite(v));
 for(const [layer,a] of Object.entries(p.layers))visited.add(layer+':'+a.id);
 if(event)sceneEvents.push({scene:event.to,b:beat,groove:p.layers.groove.id});
 if(c&&c.position>=c.impact){const key=c.at+c.gesture;if(key!==lastHit){lastHit=key;cueHits.push({b:c.at,gesture:c.gesture,text:c.text,groove:p.layers.groove.id});}}
}
console.log('Base action changes:',sceneEvents);
console.log('Timed gesture hits:',cueHits);
assert(visited.has('groove:sway'));assert(visited.has('groove:bounce'));
assert(visited.has('gesture:none'));
assert(cueHits.filter(e=>e.text==='いつか'&&e.gesture==='reach').length>=3);
assert(cueHits.some(e=>e.text==='落ちサビに入る'&&e.gesture==='jump'&&e.b===72));
assert(cueHits.some(e=>e.gesture==='clap'));assert(cueHits.some(e=>e.gesture==='wave'));
assert(sceneEvents.some(e=>e.scene==='melodic'&&e.groove==='sway'));assert(sceneEvents.some(e=>e.scene==='peak'&&e.groove==='bounce'));
for(const layer of Object.keys(ACTIONS))for(const id of Object.keys(ACTIONS[layer])){
 const q=new BehaviorPolicy();q.preview(id,5.15);
 if(layer==='reaction')assert.equal(q.reaction.id,id);else assert.equal(q.layers[layer].id,id);
 for(let b=5.15;b<9;b+=.04)for(const v of Object.values(poseAt(q,b,{arousal:.8,groove:.8,immersion:.5,anticipation:.1})))if(typeof v==='number')assert(Number.isFinite(v));
}
const clock=new PulseClock();for(let j=0;j<1500;j++){clock.tick(.01);if(j%50===0)clock.onset()}
assert(Math.abs(clock.period-.5)<.035);assert(clock.confidence>.65);
const silent=new Listener(),pol=new BehaviorPolicy();
for(let i=0;i<600;i++){const b=i/60*2;pol.tick(b,SCENES.silence,silent.tick(1/60,SCENES.silence,b),1);}
assert.equal(pol.layers.groove.id,'rest');assert.equal(pol.layers.gesture.id,'none');assert.equal(pol.reaction,null);
// Cue preparation is before the exact target, not after it.
const phrase={at:10,unit:'second',gesture:'reach',kind:'lyric',text:'いつか'};
assert.equal(cueAt([phrase],9).active,null);
assert(cueAt([phrase],9.9).active.weight>0);
assert.equal(cueAt([phrase],10).active.weight,1);
assert.equal(cueAt([phrase],10).active.phase,'hit');
assert.equal(cueAt([phrase],11).active,null);
const jp={...phrase,at:12,gesture:'jump',kind:'section'};
const jump=poseAt(p,20,{arousal:0,groove:.25,immersion:.9},0,cueAt([jp],12).active);
assert(jump.y < -200);
// LRC is optional; exact word cues are only scheduled when a word timestamp exists.
const lrc=parseLRC('[00:01.20]いつか遠くへ\n[00:03.00]そこでいつか\n[00:10.00]<00:10.00>ねえ<00:10.74>いつか\n[00:15.50]ここから');
assert.equal(lrc.lines.length,4);
assert(lrc.events.some(e=>e.at===1.2&&e.precision==='line'));
assert(lrc.events.some(e=>e.at===10.74&&e.precision==='word'));
assert(!lrc.events.some(e=>e.at===3));
assert.equal(parseCueJSON('{"cues":[{"time":3.25,"gesture":"jump","kind":"section","label":"落ちサビ"}]}').events[0].at,3.25);
assert.throws(()=>parseCueJSON('{"cues":[{"time":1,"gesture":"bad"}]}'));
// Lyrics-free phrase detection: sustained voice-like evidence creates a cue,
// isolation and actual linguistic identity are not assumed.
const vd=new VocalPhraseDetector(),sounds=[];
for(let i=0;i<360;i++){
 const t=i/60,activity=t>=.6&&t<3.5?.95:0;
 const ev=vd.tick(t,1/60,{presence:1,vocalActivity:activity,vocalAttack:t>2.3&&t<2.35?.95:0},{arousal:.6,groove:.7});
 if(ev)sounds.push(ev);
}
assert(sounds.some(e=>e.text.includes('歌い出し')));
assert(sounds.every(e=>e.kind==='rhythm'));
assert(sounds.length>=2);console.log('Acoustic cues:',sounds);
function simulateSections(frames){const d=new SectionChangeDetector(),evs=[];for(let j=0;j<frames.length;j++)for(let i=0;i<30;i++){const e=d.live(j+i/30,frames[j],.9);if(e)evs.push(e)}return evs;}
assert.equal(simulateSections([...Array(8).fill(SCENES.quiet),SCENES.groove,...Array(7).fill(SCENES.quiet)]).length,0);
assert.equal(simulateSections([...Array(8).fill(SCENES.quiet),...Array(8).fill(SCENES.groove)]).length,1);
console.log('All timing, section and behavior tests passed.');

// Pose trajectories must stay distinguishable: wave = sideways forearm,
// reach = straight and held, fist = vertical piston, clap = both arms folded in.
{
 const calm={arousal:.6,groove:.6,immersion:.4,anticipation:0};
 const at=(id,b)=>{const q=new BehaviorPolicy();q.preview(id,1);return poseAt(q,b,calm)};
 const held=(gesture,position)=>poseAt(new BehaviorPolicy(),position,calm,0,cueAt([{at:10,unit:'beat',gesture,kind:'manual',text:'',hold:2}],position).active);
 const wave=[9.5,10.5].map(b=>at('wave',b)),fist=[10,10.5].map(b=>at('fist',b)),clap=at('clap',11),reach=[10.2,11.5].map(b=>held('reach',b));
 assert.equal(wave[0].handR,'open');assert(Math.abs(wave[0].elbowR-wave[1].elbowR)>.4);assert(Math.abs(wave[0].armR-wave[1].armR)<.15);
 assert.equal(fist[0].handL,'fist');assert(fist[0].armL-fist[1].armL>1);assert.equal(fist[0].handR,'relax');
 assert.equal(reach[0].handR,'reach');assert(reach.every(p=>Math.abs(p.elbowR)<.2));assert(Math.abs(reach[0].armR-reach[1].armR)<.15);
 assert.equal(clap.handL,'flat');assert(clap.elbowL<-1.5&&clap.elbowR>1.5);
 // Bones are rigid: the forearm must not change length while a gesture runs.
 for(const id of ['wave','fist','clap'])assert.equal(new Set([10,10.25,10.5,10.75,11].map(b=>{const p=at(id,b);return (id==='wave'?p.foreR:p.foreL).toFixed(3)})).size,1);
 // Folded in front, a fist shows its back; raised beside the head it shows the palm side.
 assert.equal(at('bounce',10).handL,'fistBack');
 const cheer=held('cheer',10.5);assert(cheer.armL>1.5&&cheer.armR<-1.5&&cheer.handL==='open');
}
console.log('Gesture trajectories are distinct.');
