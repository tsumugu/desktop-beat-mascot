import assert from 'node:assert/strict';
import {MusicStructure,analyzePCM} from './structure.mjs';
import {BehaviorPolicy,Listener,SCENES,SectionChangeDetector,demoAt,poseAt} from './behavior.mjs';
const raw={bpm:120,beats:[0,.5,1,1.5,2,2.5,3,3.5,4,4.5,5,5.5],downbeats:[0,2,4],segments:[{start:0,end:2,label:'verse'},{start:2,end:4,label:'chorus'},{start:4,end:6,label:'verse'}]};
const m=new MusicStructure(raw,6,'allin1');
assert.equal(m.beatAt(1.75),3.5);assert.equal(m.label(m.sectionAt(2)),'サビ');assert.equal(m.contextAt(1.7).next.label,'chorus');assert.equal(m.barAt(4.6).bar,3);assert.equal(m.barAt(4.6).beat,1);
assert.throws(()=>new MusicStructure({segments:[]}));assert.equal(m.contextAt(5.9).next,null);
// No section-label-to-action mapping: identical evidence and initial state
// must select the same behavior regardless of the model label.
function chosen(f,label,s){
 const p=new BehaviorPolicy(9);p.tick(8,f,s,1,{kind:'structure',source:'allin1',label,confidence:1},{suppressAutoReaction:true});
 return [p.layers.groove.id,p.layers.gesture.id,p.layers.expression.id];
}
const mellow={arousal:.25,groove:.4,immersion:.85,anticipation:.1},energetic={arousal:.84,groove:.87,immersion:.2,anticipation:.6};
assert.deepEqual(chosen(SCENES.melodic,'verse',mellow),chosen(SCENES.melodic,'chorus',mellow));
assert.notDeepEqual(chosen(SCENES.drop,'chorus',mellow),chosen(SCENES.peak,'chorus',energetic));
console.log('Same label, different acoustic evidence:',chosen(SCENES.drop,'chorus',mellow),chosen(SCENES.peak,'chorus',energetic));
// Synthetic nonmusical test signal: repeated stationary spectra A/B/A, no
// melody, source material, recording or protected music.
const sr=11025,seconds=36,pcm=new Float32Array(sr*seconds);
for(let i=0;i<pcm.length;i++){
 const t=i/sr,frequency=t>=12&&t<24?890:200;
 pcm[i]=.2*Math.sin(2*Math.PI*frequency*t)+.06*Math.sin(2*Math.PI*(frequency*2.01)*t);
}
const start=performance.now(),result=analyzePCM(pcm,sr);
console.log('Offline structural fixture:',result.segments.map(s=>[s.start.toFixed(2),s.end.toFixed(2),s.label]),'in',Math.round(performance.now()-start),'ms');
assert(result.segments.length>=3);
for(const boundary of [12,24])assert(result.segments.some(s=>Math.abs(s.start-boundary)<2));
assert(result.segments.every(s=>Number.isFinite(s.profile.energy)));
m.addProfiles(new MusicStructure(result,36,'acoustic'));assert(m.segments[0].profile);
let l=new Listener(),p=new BehaviorPolicy(),d=new SectionChangeDetector(),b=0;
for(let i=0;i<4000;i++){const f=demoAt(b,'auto');b+=f.bpm/3600;const t=i/60,s=l.tick(1/60,f,b);p.tick(b,f,s,1,d.demo(b,f));for(const x of Object.values(poseAt(p,b,s,t)))if(typeof x==='number')assert(Number.isFinite(x))}
console.log('Structure, label independence and motion tests passed');
// Presence changes scores, not the groove or reaction command at equal state.
const scoresFor=vocalPresence=>{const policy=new BehaviorPolicy(9);policy.tick(1,{...SCENES.melodic,vocalPresence},mellow,1);return policy.scores;};
const singing=scoresFor(1),instrumental=scoresFor(0),unobserved=scoresFor(null);
assert(singing.expression.sing>unobserved.expression.sing);assert(unobserved.expression.sing>instrumental.expression.sing);
assert.deepEqual(singing.groove,instrumental.groove);assert.deepEqual(singing.reaction,instrumental.reaction);
assert.equal(scoresFor(undefined).expression.sing,unobserved.expression.sing);
console.log('Vocal presence bias and absence/unknown distinction passed');
