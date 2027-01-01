import assert from 'node:assert/strict';
import {OnlineStructureTracker,RollingPCM,interpretLiveWindow,spectrumFingerprint,fingerprintSimilarity,VocalActivityTrack,liveVocalEvidence,FastVocalTracker} from './live.mjs';
// Synthetic feature fixtures; no music or note sequence is rendered.
const vector=(i,j)=>Array.from({length:20},(_,k)=>k===i||k===12+j?1:0);
const A=vector(0,0),B=vector(5,6);
assert.equal(fingerprintSimilarity(A,A),1);assert.equal(fingerprintSimilarity(A,B),0);
const tracker=new OnlineStructureTracker();const events=[];
for(let i=0;i<600;i++){
 const t=i*.1, v=t>=15&&t<30?B:A;
 const event=tracker.observe(t,v,1);if(event)events.push(event);
 if(t<30)assert(!tracker.repeatActive,'No match before second occurrence');
}
console.log('Streaming A/B/A events:',events.map(e=>[e.source,e.boundary.toFixed(1)]),tracker.sections);
assert(events.some(e=>e.boundary>=15&&e.boundary<20));assert(events.some(e=>e.boundary>=30&&e.boundary<35));assert(tracker.repeatActive);assert(tracker.match<15);
const steady=new OnlineStructureTracker();for(let i=0;i<1000;i++)steady.observe(i*.1,A,1);assert(!steady.repeatActive,'continuous texture must not masquerade as return');
// A transport reset discards old history and avoids cross-track matching.
tracker.observe(0,A,1);assert(!tracker.repeatActive);assert.equal(tracker.blocks.length,0);
const pcm=new RollingPCM(22050,28);const chunk=new Float32Array(48000).fill(.25);
for(let i=0;i<32;i++)pcm.append(chunk,48000);
const w=pcm.snapshot(),dv=new DataView(w.wav);assert.equal(w.duration,28);assert.equal(w.start,4);assert.equal(w.end,32);assert.equal(dv.getUint32(24,true),22050);assert.equal(dv.getUint32(40,true),28*22050*2);assert.equal(dv.getInt16(44,true),8192);assert.equal(new TextDecoder().decode(w.wav.slice(0,4)),'RIFF');
const result={segments:[{start:0,end:14,label:'verse'},{start:14,end:25,label:'chorus'},{start:25,end:28,label:'outro'}]};
const recent=interpretLiveWindow(result,w,32);assert.equal(recent.label,'outro');assert.equal(recent.boundary,29);assert(recent.canReevaluate);
const old=interpretLiveWindow(result,w,43);assert(!old.canReevaluate);assert(!old.usable);
const edge=interpretLiveWindow({segments:[{start:0,end:1,label:'intro'},{start:1,end:27,label:'verse'},{start:27,end:28,label:'outro'}]},w,32);assert.equal(edge.boundary,null);assert(!edge.canReevaluate);
const silent=spectrumFingerprint(new Float32Array(1024).fill(-Infinity),48000,2048);assert(silent.every(Number.isFinite));
pcm.reset();assert.equal(pcm.duration,0);assert.equal(pcm.end,0);
console.log('Causal recurrence, crop/staleness, WAV ring and reset tests passed');

// A source-separated activity trace has explicit unknowns and no future knowledge.
const vf=new VocalActivityTrack({source:'demucs',hop_seconds:.25,frames:[null,0,0,1,1,1,1,1]});
assert.equal(vf.at(.1).value,null);assert.equal(vf.at(.6).value,0);assert.equal(vf.at(1).value,1);assert.equal(vf.at(1).boundary,.75);assert.equal(vf.at(2.1).value,null);
const fresh=liveVocalEvidence(vf,{start:20,duration:2,end:22},22.6);assert.equal(fresh.value,1);assert.equal(fresh.boundary,20.75);
const stale=liveVocalEvidence(vf,{start:20,duration:2,end:22},27);assert.equal(stale.value,null);assert.equal(stale.lastValue,1);assert.equal(stale.boundary,null);
const unknown=new VocalActivityTrack({source:'demucs',hop_seconds:.25,frames:[null,null,0,0,0,0]});assert.equal(unknown.at(1).boundary,null);
assert.throws(()=>new VocalActivityTrack({source:'demucs',hop_seconds:.25,frames:[2]}));
console.log('Vocal activity timestamp, unknown and stale-evidence tests passed');

// Packet extraction across the ring wrap is sample-accurate, not audio-file analysis.
const ring=new RollingPCM(4,2);ring.append(new Float32Array([.1,.2,.3,.4,.5,.6,.7,.8,.9,1]),4);
const packet=new DataView(ring.slicePCM16(6,4));assert.equal(packet.getInt16(0,true),Math.round(.7*32767));assert.equal(packet.getInt16(6,true),32767);assert.throws(()=>ring.slicePCM16(0,1));
const fast=new FastVocalTracker();
fast.observe({end:1,score:.04});assert.equal(fast.current(1).value,null);
fast.observe({end:1.5,score:.05});assert.equal(fast.current(1.5).value,0);
fast.observe({end:2,score:.31});assert.equal(fast.current(2).value,0);
fast.observe({end:2.5,score:.32});assert.equal(fast.current(2.5).value,1);assert.equal(fast.current(2.5).boundary,2.5);
fast.observe({end:3,score:.04});assert.equal(fast.current(3).value,1);
fast.observe({end:3.5,score:.06});assert.equal(fast.current(3.5).value,0);assert.equal(fast.current(5.1).value,null);
assert(!fast.observe({end:3,score:.9}));fast.observe({end:7,score:.3});assert.equal(fast.current(7).value,null);
console.log('Native vocal hysteresis, stale-result and streaming packet tests passed');
