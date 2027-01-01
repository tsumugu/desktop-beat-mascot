const $=id=>document.getElementById(id);
const ctx=$('mascot').getContext('2d'),historyCtx=$('history').getContext('2d');
const layers=['groove','gesture','reaction','expression'];
const layerNames={groove:'基本ノリ',gesture:'仕草',reaction:'反応',expression:'表情'};
const colors={groove:'#35605a',gesture:'#8a5a12',reaction:'#b5323a',expression:'#5b6b93'};
const scenes={quiet:'静かなパート',groove:'明確なビート',melodic:'メロディ',build:'ビルドアップ',peak:'サビ',drop:'落ちサビ',silence:'無音'};
const images={};
let assetsReady=false,mini=null,nativeCompact=false;
const nativeWindow=window.mascot?.setCompact?window.mascot:null;
const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const stage=$('mascot'), history=$('history');
const audio=$('player');
let structureMap=null,acousticMap=null,importedStructure=null,structureContext=null,previousSection=null,structureToken=0,structureRibbonKey='',plannedStructureCue=null,lastStructureJump=-100,structureStatus='未解析';
let fastTracker=new FastVocalTracker(),fastSession="",fastSent=0,fastEpoch=0,fastJob=null,fastFailed=false,fastError="",fastWindow=null;
let fileVocalTrack=null,liveVocalTrack=null,liveVocalWindow=null,vocalEvidence={value:null},lastVocalBoundary=-100;
let fileAnalysisMode='live',onlineStructure=new OnlineStructureTracker(),lastLiveTransition=-100;
let liveCapture=null,liveModule=null,livePCM=new RollingPCM(),liveGeneration=0,liveJob=null,liveEstimate=null,liveFailed=false,liveLastRequest=-Infinity,liveModelStatus='待機',liveModelError='',lastModelBoundary=-100;
const loopback=location.protocol==='http:'&&['localhost','127.0.0.1'].includes(location.hostname);
let mode='demo',playing=true,beat=0,elapsed=0,bpm=88,confidence=1,scene='quiet';
let detector=null,activeStream=null,source=null,mediaSource=null,context=null,analyser=null,fileURL=null,deviceMonitorGain=null;
let listener=new Listener(),policy=new BehaviorPolicy(),clock=new PulseClock(), state=listener.state, features=demoAt(0,'auto');
let sectionDetector=new SectionChangeDetector(),transitionEvents=[],demoPreset='auto',pendingPreset=null,demoEpoch=0;
let phraseDetector=new VocalPhraseDetector(),cueEvents=[],cueState={active:null,next:null},manualCue=null,muteCueUntil=-1,knownCueData={lines:[],events:[]},cueFileName='',cueMarkers=[],lastCueKey=null;
let samples=[],lastSample=-100,prev=performance.now(),prevUI=0;
let pose=neutralPose();
const canvasParts=LAYOUT.parts.filter(p=>![28,30].includes(p.index)&&p.visible!==false).sort((a,b)=>a.z-b.z);
const partImages=Object.entries(ASSETS).map(async ([name,url])=>{const im=new Image();im.src=url;await im.decode();images[name]=im;});
Promise.all(partImages).then(()=>assetsReady=true).catch(e=>status('キャラクター画像の読み込みに失敗: '+e.message));
function status(s){$('status').textContent=s}
function setupCanvas(canvas,ct){
 const r=canvas.getBoundingClientRect(),d=Math.min(window.devicePixelRatio||1,2);
 const w=Math.max(1,Math.round(r.width*d)),h=Math.max(1,Math.round(r.height*d));
 if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
 ct.setTransform(d,0,0,d,0,0);return [r.width,r.height];
}
// ---- Character -------------------------------------------------------------
// Sleeves keep the original pixels, cut into an upper arm and a forearm.
const RIG=LAYOUT.rig,MOUTH=LAYOUT.mouth,NOSE=LAYOUT.nose,VIEW=LAYOUT.stage;
const HAND_FILE={relax:'hand_relax.png',open:'hand_open.png',reach:'hand_reach.png',fist:'hand_fist.png',fistBack:'hand_fist_back.png',flat:'hand_flat.png'};
function armState(side){
 const d=side==='l'?1:-1,K=side.toUpperCase();
 const angle=RIG.rest+pose['arm'+K]*d,bend=pose['elbow'+K]*d;
 // Forearms that cross the torso or pass the head are drawn over it.
 return {side,d,angle,bend,fold:bend<-.45,wrist:pose['wrist'+K]*d,fore:pose['fore'+K],hand:pose['hand'+K],front:bend<-.45||angle+bend>1.9};
}
function drawHand(arm){
 const hand=images[HAND_FILE[arm.hand]],hs=RIG.hand.scale;
 ctx.rotate(Math.PI+arm.wrist);ctx.scale(hs,hs);
 ctx.drawImage(hand,-RIG.hand.wrist[0],-RIG.hand.wrist[1]);
}
// Two rigid bones with a real elbow. Nothing bends along its length: the outlined pieces
// are laid down first, then their outline-free insides, which merges them into one silhouette.
function drawArm(arm,pass){
 const T=RIG.sleeve,F=RIG.bones,k=T.scale,ex=F.elbowX[arm.side];
 const upper=1-.15*clamp(-arm.bend/1.5),join=shoulderJoin(arm),[px,py]=shoulderPivot(arm);
 if(pass==='front'&&!arm.front)return;
 const piece=(name,top,rows,from=0)=>{const im=images['sleeve_'+name+'_'+arm.side+'.png'],h=(rows||im.height)-from;ctx.drawImage(im,0,from,im.width,h,(F.x-ex)*k,(top+from-F.elbow)*k,im.width*k,h*k);};
 const lower=inside=>{ctx.save();ctx.rotate(arm.bend);ctx.scale(1,arm.fore);piece(inside?'fore_in':'fore',F.fore);ctx.restore();};
 const over=inside=>{ctx.save();ctx.scale(1,upper);if(inside)piece('upper_in',0);
  else{ // drawShoulder outlines the sleeve root, so here it is plain cloth
   if(!join)piece('root',0,RIG.armhole.row+1);
   piece('upper',0,arm.fold?F.elbow:0,RIG.armhole.row);
  }
  ctx.restore();};
 ctx.save();ctx.translate(px,py);if(arm.d<0)ctx.scale(-1,1);ctx.rotate(arm.angle);
 ctx.translate((ex-T.axis)*k,(F.elbow-T.pivot)*k*upper); // origin = elbow
 if(pass==='back')over(false);
 if(pass==='front'||!arm.front){
  ctx.save();ctx.rotate(arm.bend);ctx.translate((T.axis-ex)*k,(T.cuff-F.elbow)*k*arm.fore);drawHand(arm);ctx.restore();
  lower(false);
  // A forearm folded in front really lies on top of the upper arm, so its outline stays.
  if(!arm.fold){over(true);lower(true);drawElbowCrease(arm.bend);}
 }
 ctx.restore();
}
// The shoulder rides up and out with a raised arm, and stays under the cardigan corner when it turns inward.
function shoulderPivot(arm){
 const [sx,sy]=RIG.shoulder[arm.side],lift=clamp((arm.angle-1.2)/1.6),inward=Math.max(0,RIG.rest-arm.angle);
 return [sx+arm.d*(150*inward-40*lift),sy-46*lift];
}
const shoulderJoin=arm=>ease((arm.angle-.75)/.5);
// The cardigan image has no line at the shoulder and side; it is drawn here as strokes of constant width.
// Arm down: the sleeve hangs behind the cardigan, as in the original drawing. Arm raised: the shoulder
// line runs on into the sleeve, the side into the underarm, and the armhole line browns into a seam.
// The lines change shape continuously and stop short of each other, so they never pile up into a thick one.
function along(points,axis,value){ // other coordinate where a monotonic polyline reaches value
 let i=1;while(i<points.length-1&&(points[i][axis]-value)*(points[0][axis]-value)>0)i++;
 const p=points[i-1],q=points[i];return lerp(p[1-axis],q[1-axis],(value-p[axis])/((q[axis]-p[axis])||1));
}
function resample(points,n=28){ // n+1 points evenly spaced along a polyline
 const d=[0];for(let i=1;i<points.length;i++)d.push(d[i-1]+Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]));
 const out=[];let i=1;
 for(let k=0;k<=n;k++){const t=d[d.length-1]*k/n;while(i<d.length-1&&d[i]<t)i++;const f=(t-d[i-1])/((d[i]-d[i-1])||1);out.push([0,1].map(a=>lerp(points[i-1][a],points[i][a],f)));}
 return out;
}
function bezier(p,pt,q,qt,h=.4){ // from p leaving along pt, arriving at q along qt
 const n=Math.hypot(q[0]-p[0],q[1]-p[1])*h,out=[];
 for(let k=0;k<=28;k++){const t=k/28,u=1-t;out.push([0,1].map(a=>u*u*u*p[a]+3*u*u*t*(p[a]+pt[a]*n)+3*u*t*t*(q[a]-qt[a]*n)+t*t*t*q[a]));}
 return out;
}
function distance(p,points){ // from a point to a polyline
 let best=1e9;
 for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i],dx=b[0]-a[0],dy=b[1]-a[1],t=clamp(((p[0]-a[0])*dx+(p[1]-a[1])*dy)/((dx*dx+dy*dy)||1));best=Math.min(best,Math.hypot(a[0]+dx*t-p[0],a[1]+dy*t-p[1]));}
 return best;
}
function trimStart(points,other,gap){ // drop the beginning that runs closer than gap to another line
 let last=distance(points[0],other);if(last>=gap)return points;
 for(let i=1;i<points.length;i++){const d=distance(points[i],other);if(d>=gap){const t=(gap-last)/((d-last)||1);return [[0,1].map(a=>lerp(points[i-1][a],points[i][a],t)),...points.slice(i)];}last=d;}
 return [];
}
function drawShoulder(arm){
 const join=shoulderJoin(arm);
 const H=RIG.armhole,T=RIG.sleeve,k=T.scale,[px,py]=shoulderPivot(arm),mirror=arm.d<0,jx=mirror?H.mirror-px:px;
 const s=Math.sin(arm.angle),c=Math.cos(arm.angle),upper=1-.15*clamp(-arm.bend/1.5),v=(H.row-T.pivot)*k*upper;
 const at=(u,w)=>[jx+u*c-w*s,py+u*s+w*c],bone=[-s,c]; // sleeve -> cardigan space (viewer-left side)
 // The cardigan's own outline: collar to shoulder corner, then down the side.
 const body=H.body[arm.side],yoke=body.points.slice(0,body.corner+1),flank=body.points.slice(body.corner),corner=flank[0],sideLine=y=>along(flank,1,y);
 const [out,inn]=H.edge[arm.side],vc=Math.max(v,(jx+inn*c-426)/Math.max(s,.3)); // the underarm end stays clear of the body
 const high=clamp((arm.angle-.9)/1.8),ax=lerp(470,612,clamp((arm.angle-.75)/1.9)),A=[ax,along(yoke,0,ax)],B=at(out,v),C=at(inn,vc);
 // Height where a sleeve edge crosses the side line.
 const crossing=u=>{let lo=corner[1],hi=2100;for(let n=0;n<16;n++){const y=(lo+hi)/2;if(jx+u*c-(y-py-u*s)/c*s>sideLine(y)===c>0)lo=y;else hi=y;}return lo;};
 const meet=crossing(inn),dy=Math.min(meet+45,lerp(1950,1850,high)),D=[sideLine(dy),dy];
 const side=(a,b)=>[[sideLine(a),a],...flank.filter(p=>p[1]>a&&p[1]<b),[sideLine(b),b]],emerge=Math.max(corner[1]+2,crossing(out));
 const mix=(from,to)=>{from=resample(from);to=resample(to);return from.map((p,i)=>[lerp(p[0],to[i][0],join),lerp(p[1],to[i][1],join)]);};
 const shoulder=[A,...yoke.filter(p=>p[0]<ax)];
 const hanging=[...shoulder,...side(corner[1]+2,emerge),B],top=join?mix(hanging,bezier(A,[-.95,.31],B,bone)):hanging;
 const under=mix([C,...side(Math.min(meet,dy),dy)],bezier(C,[s,-c],D,[.1,1]));
 const line=points=>{for(const p of points)ctx.lineTo(...p)};
 ctx.save();if(mirror){ctx.translate(H.mirror,0);ctx.scale(-1,1);}
 ctx.lineCap='round';ctx.lineJoin='round';
 if(join){
 // Cloth between the cardigan and the sleeve.
 ctx.fillStyle=H.cloth;ctx.beginPath();line(top);line([at(out,v+3),at(inn,vc+3)]);line(under);
 line([[D[0]+14,D[1]],[466,1640],[478,1545],[A[0],A[1]+24]]);ctx.closePath();ctx.fill();
 // Details of the hanging sleeve fade out on the cloth, inside the outline.
 ctx.save();ctx.beginPath();line(top);line([at(out,v+3),at(inn,vc+3)]);line(under);line(side(corner[1],dy).reverse());ctx.closePath();ctx.clip();
 const root=images['sleeve_root_'+arm.side+'.png'];ctx.translate(jx,py);ctx.rotate(arm.angle);ctx.scale(1,upper);
 const rows=(a,b)=>ctx.drawImage(root,0,a,root.width,b-a,(RIG.bones.x-T.axis)*k,(a-T.pivot)*k,root.width*k,(b-a)*k);
 rows(H.row,root.height);ctx.globalAlpha=clamp(1-join*6);rows(0,H.row+1);
 ctx.restore();
 // The hanging fold beside the armhole opens up: its shade fades out down to the underarm.
 const fade=ctx.createLinearGradient(0,D[1]-130,0,D[1]-10);fade.addColorStop(0,H.cloth);fade.addColorStop(1,H.cloth+'00');
 ctx.globalAlpha=join;ctx.fillStyle=fade;ctx.beginPath();line(side(1625,D[1]));line([[530,D[1]],[526,1700],[516,1625]]);ctx.closePath();ctx.fill();
 // Underarm shade continues the one painted on the sleeve.
 ctx.globalAlpha=join;ctx.fillStyle=H.shade;ctx.beginPath();line([at(inn,vc+7)]);line(under);
 line(bezier(D,[-.1,-1],at(H.shadeFrom,vc),bone,.34));line([at(H.shadeFrom,vc+7)]);ctx.closePath();ctx.fill();
 }
 if(join<1){ctx.globalAlpha=1-join;ctx.strokeStyle='rgb('+H.seam.join(',')+')';ctx.lineWidth=7;ctx.beginPath();line([[502,1700],[496,1752],[489,1805]]);ctx.stroke();}
 ctx.globalAlpha=1;
 const end=body.points[body.points.length-1][1],ink='#060505';
 const stroke=(points,color,width)=>{ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();line(points);ctx.stroke();};
 // Armhole line: black side of the cardigan when the arm hangs, sleeve seam when it is raised.
 if(join){
  const p=[A[0]-14,A[1]+6],q=[lerp(470,530,high),1620],e=[D[0]+4,D[1]-20];
  const seam=Array.from({length:25},(_,i)=>{const t=i/24,u=1-t;return [0,1].map(a=>u*u*p[a]+2*u*t*q[a]+t*t*e[a])});
  const armhole=trimStart(trimStart(mix(side(corner[1]+2,dy),seam),top,20).reverse(),under,20*join);
  stroke(armhole,'rgb('+H.seam.map((n,i)=>Math.round(lerp([6,5,5][i],n,join))).join(',')+')',lerp(H.line,7,join));
  stroke([at(inn,vc+10),...under,...side(dy,end)],ink,H.line);
 }else stroke(trimStart(resample(side(corner[1]+2,end),40),[[sideLine(emerge),emerge],B],20),ink,H.line);
 stroke([...yoke.filter(p=>p[0]>ax),...top],ink,H.line);
 ctx.restore();
}
function drawElbowCrease(bend){
 const t=clamp((bend-.35)/.6);if(!t)return;
 // One short fold running from the crook of the elbow toward its point.
 const half=150,reach=half/Math.cos(Math.min(bend,2)/2);
 ctx.save();ctx.rotate(bend/2);ctx.globalAlpha=t;ctx.strokeStyle='#764836';ctx.lineWidth=8;ctx.lineCap='round';
 ctx.beginPath();ctx.moveTo(-reach,0);ctx.quadraticCurveTo(60-reach,4,125-reach,26);ctx.stroke();
 ctx.restore();
}
function faceFile(part,e){
 const blink=(elapsed%4.7)>4.58;
 return e==='cheer'?'part_32_excite.png':e==='happy'?'part_32_happy.png':e==='immersed'||blink?'part_31.png':part.file;
}
function drawPart(part,e){
 const im=images[part.index===32?faceFile(part,e):part.file]||images[part.file];
 let x=part.cx,y=part.cy,ang=part.rot*Math.PI/180;
 const head=['face','bangs','back_hair','bun'].includes(part.name)||[27,29,32].includes(part.index);
 if(head){
  const cx=1046,cy=1110,dx=x-cx,dy=y-cy;
  x=cx+dx*Math.cos(pose.head)-dy*Math.sin(pose.head);
  y=cy+dx*Math.sin(pose.head)+dy*Math.cos(pose.head);
  ang+=pose.head;
  if(part.name==='back_hair'||part.name==='bun'||part.name==='bangs')ang+=Math.sin(beat*TAU/4-.2)*Math.abs(pose.x)*.00055;
 }
 const w=im.width,h=im.height,[l,t,r,b]=part.trim||[0,0,0,0];
 ctx.save();ctx.translate(x,y);ctx.rotate(ang);ctx.scale((part.flip?-1:1)*part.scale,part.scale);ctx.translate(-part.pivot[0]*w,-part.pivot[1]*h);
 // Only the mouth changes while singing or cheering; eyes and brows stay as drawn.
 const mouth=part.index!==32?null:e==='cheer'?MOUTH.cheer:e==='sing'&&Math.sin(beat*TAU/2)>.05?MOUTH.sing:null;
 const bottom=mouth?MOUTH.split:h-b;
 if(part.index===32){ // the nose sits a little higher than in the source image
  const [nx,ny,nw,nh]=NOSE.box;
  ctx.save();ctx.beginPath();ctx.rect(0,0,w,h);ctx.rect(nx,ny,nw,nh);ctx.clip('evenodd');ctx.drawImage(im,l,t,w-l-r,bottom-t,l,t,w-l-r,bottom-t);ctx.restore();
  ctx.drawImage(im,nx,ny,nw,nh,nx,ny-NOSE.up,nw,nh);
 }else ctx.drawImage(im,l,t,w-l-r,bottom-t,l,t,w-l-r,bottom-t);
 if(mouth){
  const m=images[mouth],[cx,cy]=MOUTH.center[mouth],zoom=MOUTH.zoom; // open mouths grow around their own centre
  ctx.translate(MOUTH.origin[0]+cx*MOUTH.scale,MOUTH.origin[1]+cy*MOUTH.scale);ctx.scale(MOUTH.scale*zoom,MOUTH.scale*zoom);ctx.drawImage(m,-cx,-cy);
 }
 ctx.restore();
}
let stageCenter=-1;
function drawMascot(){
 const [w,h]=setupCanvas(stage,ctx);ctx.clearRect(0,0,w,h);
 if(h<40||w<40)return;
 // Keep raised hands clear of the pose buttons: fit beside them, off-centre only if needed.
 const side=mini||nativeCompact||$('previews').offsetTop>h*.8?0:$('previews').offsetWidth,reach=VIEW.width/2;
 const scale=Math.min(w/VIEW.width,(w-side)/(VIEW.width*.94),h/VIEW.height),cx=Math.min(w/2,Math.max(w-side-reach*.94*scale,reach*.94*scale));
 if(Math.abs(cx-stageCenter)>.5){stageCenter=cx;$('stageArea').style.setProperty('--cx',cx+'px');$('stageArea').style.setProperty('--unit',scale+'px');}
 if(!nativeCompact)drawBackdrop(w,h,cx,scale);
 if(!assetsReady)return;
 drawNotes(cx,h,scale);
 const [rootX,rootY]=VIEW.root,floor=h+(rootY-VIEW.ground)*scale;
 ctx.save();
 const sway=w<h*1.05?.35:1; // portrait windows have no room for the full side step
 ctx.translate(cx+pose.x*scale*sway,floor+pose.y*scale);ctx.rotate(pose.tilt*(sway<1?.6:1));ctx.scale(scale,scale*pose.scaleY);ctx.translate(-rootX,-rootY);
 const arms={arm_l:armState('l'),arm_r:armState('r')};
 for(const part of canvasParts){if(arms[part.name])drawArm(arms[part.name],'back');else drawPart(part,pose.expression);if(part.name==='cardigan'){drawShoulder(arms.arm_l);drawShoulder(arms.arm_r);}}
 drawArm(arms.arm_l,'front');drawArm(arms.arm_r,'front');
 ctx.restore();
}
// The room is her mood: dusk blue when absorbed, apricot when excited. The record
// behind her turns with the beat, so the background needs no meters.
const ROOM={calm:[134,176,166],dusk:[132,154,190],glow:[242,172,118]};
function drawBackdrop(w,h,x,scale){
 const a=Math.pow(clamp(state.arousal),1.5)*.9,i=clamp(state.immersion)*(1-clamp(state.arousal))*.9;
 const wall=ROOM.calm.map((v,k)=>lerp(lerp(v,ROOM.dusk[k],i),ROOM.glow[k],a)),tint=(t,o=1)=>'rgba('+wall.map(v=>Math.round(lerp(v,255,t))).join(',')+','+o+')';
 ctx.fillStyle=tint(0);ctx.fillRect(0,0,w,h);
 const hit=playing&&!reducedMotion?Math.pow(1-mod(beat,1),3)*clamp(features.pulse??0)*features.presence:0;
 const R=Math.min(w*.47,1330*scale)*(1+.022*hit),y=h-1480*scale;
 ctx.fillStyle=tint(.20);ctx.beginPath();ctx.arc(x,y,R,0,TAU);ctx.fill();
 const sheen=ctx.createConicGradient(reducedMotion?.6:beat*TAU/16,x,y);
 for(const o of [0,.5]){sheen.addColorStop(o,tint(.5,0));sheen.addColorStop(o+.07,tint(.5,.55));sheen.addColorStop(o+.14,tint(.5,0));}
 sheen.addColorStop(1,tint(.5,0));ctx.fillStyle=sheen;ctx.fill();
 ctx.strokeStyle=tint(.36);ctx.lineWidth=1.5;
 for(let r=.58;r<1;r+=.07){ctx.beginPath();ctx.arc(x,y,R*r,0,TAU);ctx.stroke();}
}
function drawNotes(cx,h,scale){
 if(pose.expression!=='sing'||reducedMotion)return;
 ctx.fillStyle=ctx.strokeStyle='#1d2424';ctx.lineCap='round';
 for(let k=0;k<2;k++){
  const t=mod(beat/4+k/2,1),x=cx+(690+k*150+60*Math.sin(t*5+k))*scale,y=h-(1500+t*620)*scale,u=52*scale;
  ctx.globalAlpha=Math.sin(t*Math.PI);ctx.lineWidth=u*.34;
  ctx.beginPath();ctx.ellipse(x,y,u,u*.74,-.4,0,TAU);ctx.fill();
  ctx.beginPath();ctx.moveTo(x+u*.82,y-u*.2);ctx.lineTo(x+u*.82,y-u*3.1);ctx.quadraticCurveTo(x+u*1.2,y-u*2.2,x+u*2,y-u*1.9);ctx.stroke();
 }
 ctx.globalAlpha=1;
}
function drawHistory(){
 const [w,h]=setupCanvas(history,historyCtx),c=historyCtx;
 c.clearRect(0,0,w,h);const x=65,end=w-8,span=end-x,top=18,rowH=(h-top-5)/4,b0=beat-16;
 c.font='10px '+getComputedStyle(document.documentElement).getPropertyValue('--mono');c.textBaseline='middle';
 for(let bi=Math.ceil(b0/4)*4;bi<=beat;bi+=4){
   const tx=x+(bi-b0)*span/16;
   c.strokeStyle='#e4d8c0';c.beginPath();c.moveTo(tx,top-3);c.lineTo(tx,h);c.stroke();
   c.fillStyle='#5c5a50';c.fillText(bi<0?'':String(Math.floor(bi/4)+1),tx+3,8);
 }
 layers.forEach((layer,i)=>{
   const y=top+rowH*i+3;c.font='11px sans-serif';c.fillStyle='#5c5a50';c.fillText(layerNames[layer],0,y+10);
   c.fillStyle='#f2e6cf';c.fillRect(x,y,span,rowH-7);
   let groups=[];
   for(const sample of samples){
    if(sample.b<b0-.3)continue;
    const id=sample[layer],previous=groups.at(-1);
    if(previous&&previous.id===id)previous.e=sample.b+.25;
    else groups.push({id,s:sample.b,e:sample.b+.25});
   }
   groups.forEach(g=>{
     if(g.id==='none'||!g.id)return;
     const a=Math.max(x,x+(g.s-b0)*span/16),z=Math.min(end,x+(g.e-b0)*span/16),bw=z-a-1;
     if(bw<=0)return;c.fillStyle=colors[layer];c.globalAlpha=g.id==='rest'||g.id==='neutral'?.45:.9;
     c.fillRect(a,y,bw,rowH-7);c.globalAlpha=1;
     const name=LABEL[g.id]||g.id;c.font='10px sans-serif';
     if(bw>c.measureText(name).width+8){c.fillStyle='#fff';c.fillText(name,a+4,y+(rowH-7)/2);}
   })
 });
 for(const event of transitionEvents){
  if(event.beat<b0||event.beat>beat)continue;
  const tx=x+(event.beat-b0)*span/16;
  c.save();c.strokeStyle='#c8373f';c.lineWidth=1.5;c.setLineDash([3,3]);c.beginPath();c.moveTo(tx,top-6);c.lineTo(tx,h);c.stroke();c.restore();
  c.fillStyle='#c8373f';c.beginPath();c.moveTo(tx,top-2);c.lineTo(tx-4,top-8);c.lineTo(tx+4,top-8);c.closePath();c.fill();
 }
 for(const ev of cueMarkers){
   if(ev.beat<b0||ev.beat>beat)continue;
   const x0=x+(ev.beat-b0)*span/16,y0=top+rowH*(ev.gesture==='jump'?2:1)+rowH-5;
   c.fillStyle='#1d2424';c.beginPath();c.arc(x0,y0,3.5,0,TAU);c.fill();
  }
  c.strokeStyle='#1d2424';c.beginPath();c.moveTo(end,top-6);c.lineTo(end,h);c.stroke();
}
class AudioFeatures{
 constructor(node,rate){this.node=node;this.rate=rate;this.freq=new Float32Array(node.frequencyBinCount);this.wave=new Float32Array(node.fftSize);this.prior=null;this.fluxMean=.005;this.fluxDev=.003;this.lastOnset=-10;this.slow=.1;this.fast=.1;this.peak=.02;this.midPeak=.03;this.beatAcc=.28;this.lastRelease=-20;this.releaseEnd=-1;this.energyStart=0;this.buildup=0;this.spectral=0;this.features={};this.midEnergyPeak=.0005;this.midFluxMean=.004;this.midFluxDev=.005;this.vocalActivity=0;this.fingerprint=null;this.lastFingerprint=-Infinity;}
 tick(dt,sec,clock){
  this.node.getFloatTimeDomainData(this.wave);
  let sum=0;for(const i of this.wave)sum+=i*i;const rms=Math.sqrt(sum/this.wave.length);
  this.peak=Math.max(.018,this.peak*Math.exp(-dt/30),rms);
  const presence=clamp((rms-.0009)/.008);
  const energy=clamp(Math.pow(rms/this.peak,.65));
  this.fast=follow(this.fast,energy,dt,.30);this.slow=follow(this.slow,energy,dt,4.5);
  this.node.getFloatFrequencyData(this.freq);
  if(sec-this.lastFingerprint>=.09){this.fingerprint=spectrumFingerprint(this.freq,this.rate,this.node.fftSize);this.lastFingerprint=sec;}
  const bins=this.freq.length,bandHz=this.rate/(bins*2);let flux=0,low=0,mid=0,high=0,lc=0,mc=0,hc=0,tot=0,peakBin=0,bassPower=0,highPower=0,totalPower=0,vocalPower=0,harmonicPeak=0;
  const now=new Float32Array(bins);
  for(let j=1;j<bins;j++){
    const hz=j*bandHz;if(hz>9500)break;
    // log-compressed absolute magnitudes prevent background hiss from dominating.
    const a=Number.isFinite(this.freq[j])?Math.pow(10,this.freq[j]/20):0;
    const v=Math.log1p(a*35);
    totalPower+=a*a;if(hz<180)bassPower+=a*a;if(hz>2500)highPower+=a*a;if(hz>=220&&hz<3200)vocalPower+=a*a;
    now[j]=v;const diff=this.prior?Math.max(0,v-this.prior[j]):0;
    if(hz<180){low+=diff;lc++}
    else if(hz<2200){mid+=diff;mc++}
    else{high+=diff;hc++}
    if(hz>100&&hz<3500){tot+=a;peakBin=Math.max(peakBin,a);if(j>2&&this.freq[j]>this.freq[j-1]+2&&this.freq[j]>this.freq[j+1]+2)harmonicPeak+=a*a;}
  }
  this.prior=now;low/=Math.max(1,lc);mid/=Math.max(1,mc);high/=Math.max(1,hc);
  flux=low*.45+mid*.4+high*.15;
  const threshold=this.fluxMean+1.5*this.fluxDev+.009;
  const onset=presence>.25&&flux>threshold&&sec-this.lastOnset>.17;
  this.fluxDev=follow(this.fluxDev,Math.abs(flux-this.fluxMean),dt,.6);this.fluxMean=follow(this.fluxMean,flux,dt,.8);
  if(onset){
   clock.onset();this.lastOnset=sec;
   const sharp=clamp((mid+high)*5);const align=1-Math.min(1,Math.abs(clock.beat-Math.round(clock.beat))*3);
   this.beatAcc=follow(this.beatAcc,sharp*align,.2,.5);
  }else this.beatAcc=follow(this.beatAcc,.1,dt,3);
  const pulse=presence*clamp(.10+clock.confidence*.85);
  const accent=onset?clamp(flux/(threshold+.0001)*.48):clamp((1-(sec-this.lastOnset)/.28)*.65);
  const melodic=clamp(.38+(peakBin/(tot+.0001))*.95+(.7-pulse)*.42);
  const voiceBand=vocalPower/(totalPower+.000001);
  const tonalShare=clamp(harmonicPeak/(vocalPower+.000001));
  this.midEnergyPeak=Math.max(.0005,this.midEnergyPeak*Math.exp(-dt/12),vocalPower);
  const midLevel=clamp(Math.sqrt(vocalPower/this.midEnergyPeak));
  const cueThreshold=this.midFluxMean+1.4*this.midFluxDev+.005;
  const vocalAttack=onset?clamp(mid/(cueThreshold+.0001)*.52)*clamp(mid/(low+high*.6+.004)*.85):0;
  this.midFluxDev=follow(this.midFluxDev,Math.abs(mid-this.midFluxMean),dt,.6);this.midFluxMean=follow(this.midFluxMean,mid,dt,.8);
  const activityTarget=presence*clamp(.52*clamp((voiceBand-.12)*2.1)+.23*tonalShare+.25*midLevel);
  this.vocalActivity=follow(this.vocalActivity,activityTarget,dt,.12);
  this.buildup=follow(this.buildup,clamp((this.fast-this.slow)*3.0),dt,.6);
  if(presence>.6&&energy>.78&&this.buildup>.33&&sec-this.lastRelease>12&&accent>.55){
   this.lastRelease=sec;this.releaseEnd=sec+1.2;
  }
  return {presence,vocalActivity:this.vocalActivity,vocalAttack,energy:this.fast,pulse,backbeat:presence*pulse*clamp(.25+this.beatAcc*.8),melody:presence*melodic,accent,build:presence*this.buildup,release:sec<this.releaseEnd?1:0,bassTone:clamp(bassPower/(totalPower+.000001)),brightness:clamp(highPower/(totalPower+.000001)*2),name:presence>.15?'audio':'silence'};
 }
}
function resetModel(){resetLiveTracking();beat=0;elapsed=0;previousSection=null;structureContext=null;plannedStructureCue=null;lastStructureJump=-100;sectionDetector=new SectionChangeDetector();transitionEvents=[];demoPreset=$('scenario').value;pendingPreset=null;demoEpoch=0;phraseDetector=new VocalPhraseDetector();cueEvents=[];cueState={active:null,next:null};manualCue=null;muteCueUntil=-1;cueMarkers=[];lastCueKey=null;clock=new PulseClock();listener=new Listener();policy=new BehaviorPolicy();state=listener.state;samples=[];lastSample=-100;pose=neutralPose();if(analyser&&context)detector=new AudioFeatures(analyser,context.sampleRate);}
function isLiveAnalysis(){return mode==='screen'||mode==='file'&&fileAnalysisMode==='live'&&!structureMap;}
function resetLiveTracking(){
 resetFastVocal();onlineStructure.reset();lastLiveTransition=-100;liveVocalTrack=null;liveVocalWindow=null;vocalEvidence={value:null};lastVocalBoundary=-100;livePCM.reset();liveGeneration++;liveEstimate=null;lastModelBoundary=-100;liveLastRequest=-Infinity;liveFailed=false;liveModelError='';liveModelStatus='待機';
}
function stopCapture(){
 if(liveCapture){const {input,node,sink}=liveCapture;try{input.disconnect(node);node.disconnect();sink.disconnect();node.port.onmessage=null}catch{}liveCapture=null;}
 resetFastVocal();liveGeneration++;livePCM.reset();liveEstimate=null;liveVocalTrack=null;liveVocalWindow=null;vocalEvidence={value:null};
}
const captureProcessor=`class MascotAudioCapture extends AudioWorkletProcessor {
 constructor(){super();this.data=new Float32Array(4096);this.offset=0;}
 process(inputs){const channels=inputs[0];if(!channels?.length)return true;for(let i=0;i<channels[0].length;i++){let x=0;for(const c of channels)x+=c[i];this.data[this.offset++]=x/channels.length;if(this.offset===this.data.length){this.port.postMessage(this.data,[this.data.buffer]);this.data=new Float32Array(4096);this.offset=0;}}return true;}
} registerProcessor('mascot-audio-capture',MascotAudioCapture);`;
async function startCapture(input,token){
 if(!loopback)return;
 if(!context?.audioWorklet){liveFailed=true;liveModelStatus='AudioWorklet非対応';liveModelError='ローカル音声のバッファを作れません';fastFailed=true;fastError=liveModelError;return;}
 try{
  if(!liveModule){const url=URL.createObjectURL(new Blob([captureProcessor],{type:'application/javascript'}));liveModule=context.audioWorklet.addModule(url).finally(()=>URL.revokeObjectURL(url));}
  await liveModule;if(token!==structureToken||source!==input||!isLiveAnalysis())return;
  const node=new AudioWorkletNode(context,'mascot-audio-capture');const sink=context.createGain();sink.gain.value=0;
  input.connect(node);node.connect(sink);sink.connect(context.destination);liveCapture={input,node,sink};
  node.port.onmessage=e=>{
   if(liveCapture?.node!==node||!playing||!isLiveAnalysis())return;
   try{livePCM.append(e.data,context.sampleRate);void maybeFastVocal();if($('liveMLX').checked)void maybeInferLive()}catch(err){liveFailed=true;liveModelError=err.message;liveModelStatus='音声バッファ失敗';}
  };
 }catch(err){liveModule=null;liveFailed=true;liveModelError=err.message;liveModelStatus='音声バッファを開始できません';fastFailed=true;fastError=err.message;}
}
function resetFastVocal(start=0){
 fastEpoch++;fastTracker.reset();fastSession='v'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,10);fastSent=start;fastFailed=false;fastError='';fastWindow=null;
}
async function maybeFastVocal(){
 const size=Math.round(livePCM.rate*.5);
 if(!loopback||!isLiveAnalysis()||fastFailed||fastJob||livePCM.total-fastSent<size)return;
 // Do not retain an ever-growing queue if the browser or native model stalls.
 if(livePCM.total-fastSent>livePCM.rate*2||fastSent<livePCM.total-livePCM.count)resetFastVocal(livePCM.total-size);
 const start=fastSent,session=fastSession,epoch=fastEpoch,job={epoch};
 const chunk=livePCM.slicePCM16(start,size);fastSent+=size;fastJob=job;
 try{
  const response=await fetch('/api/vocal-stream?session='+encodeURIComponent(session)+'&start='+start,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:chunk});
  const raw=await response.json().catch(()=>({}));if(epoch!==fastEpoch)return;
  if(response.status===409){fastSent=start;return;}
  if(!response.ok)throw new Error(raw.error||'HTTP '+response.status);
  if(Number.isFinite(raw.window_seconds))fastWindow=raw.window_seconds;
  if(raw.result&&livePCM.end-raw.result.end<=1.5)fastTracker.observe(raw.result);
 }catch(err){if(epoch===fastEpoch){fastFailed=true;fastError=err.message;fastTracker.reset();console.warn('Native vocal classifier:',err);}}
 finally{if(fastJob===job)fastJob=null;}
}
$('retryVocal').onclick=()=>{resetFastVocal(livePCM.total);if(!liveCapture&&source)void startCapture(source,structureToken);};
async function maybeInferLive(){
 if(!loopback||!isLiveAnalysis()||!$('liveMLX').checked||liveFailed||liveJob||livePCM.duration<24||livePCM.end-liveLastRequest<8)return;
 const generation=liveGeneration,window=livePCM.snapshot(),job={generation};liveJob=job;liveLastRequest=window.end;
 liveModelStatus='MLX 推論中（初回は重み取得）';
 try{
  const response=await fetch('/api/analyze?format=wav&mode=live',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:window.wav});
  const raw=await response.json().catch(()=>({}));
  if(generation!==liveGeneration)return;
  if(response.status===409){liveModelStatus='前の解析の終了を待機';return;}
  if(!response.ok)throw new Error(raw.error||'HTTP '+response.status);
  liveVocalTrack=parseVocalTrack(raw.vocal_activity);liveVocalWindow=liveVocalTrack?{start:window.start,duration:window.duration,end:window.end}:null;
  liveEstimate=raw.segments?.length?interpretLiveWindow(raw,window,livePCM.end):null;
  liveModelError=raw.structure_error||'';liveModelStatus=(raw.structure_error?'MLX 歌唱推定のみ（構造推定失敗）':'MLX 逐次推論')+' '+(Number.isFinite(raw.runtime_seconds)?raw.runtime_seconds.toFixed(1)+'秒':'完了');
 }catch(err){if(generation===liveGeneration){liveFailed=true;liveModelError=err.message;liveModelStatus='MLX 推論失敗（軽量解析で継続）';console.error('MLX live analysis',err);}}
 finally{if(liveJob===job)liveJob=null;}
}
function parseVocalTrack(raw){if(!raw)return null;try{return new VocalActivityTrack(raw)}catch(err){console.warn('Invalid vocal activity',err);return null}}
function currentVocalEvidence(){
 if(mode==='file'&&fileVocalTrack){const e=fileVocalTrack.at(audio.currentTime);return {...e,source:'full',lastValue:e.value,age:0,boundary:e.boundary!==null&&audio.currentTime-e.boundary<=.75?e.boundary:null};}
 if(isLiveAnalysis()&&loopback&&!fastFailed){return {...fastTracker.current(livePCM.end),source:'native'};}
 if(isLiveAnalysis()&&liveVocalTrack){return {...liveVocalEvidence(liveVocalTrack,liveVocalWindow,livePCM.end),source:'live'};}
 return {value:null,lastValue:null,age:null,boundary:null};
}
function vocalTransition(){
 const e=vocalEvidence;if(e.value===null||e.boundary===null||!Number.isFinite(e.boundary)||e.boundary<=lastVocalBoundary||confidence<.35||features.presence<.15)return null;
 // Consume this boundary even if another evidence source supersedes it.
 lastVocalBoundary=e.boundary;return {beat,kind:e.value===1?'vocal_start':'vocal_end',source:e.source==='native'?'native-vocal':'demucs-vocal',confidence:.60};
}
function updateVocalUI(){
 const el=$('vocalIndicator'),detail=$('vocalDetails'),retry=$('retryVocal');el.hidden=mode==='demo';detail.hidden=mode==='demo';retry.hidden=!isLiveAnalysis()||!fastFailed;if(mode==='demo')return;
 const e=vocalEvidence,known=e.value===0||e.value===1,label=e.value===1?'歌唱あり':e.value===0?'歌唱なし':'歌唱不明';
 el.textContent=label;el.dataset.vocal=known?String(e.value):'unknown';
 let text=known?'Demucsの分離ボーカルから推定':'歌唱の確認を待っています';
 if(e.source==='native'){text='Sound Analysis · '+(fastWindow??1).toFixed(1)+'秒窓'+(e.score===null?' · 解析開始を待機':' · 歌唱スコア '+Math.round(e.score*100)+'% · '+e.age.toFixed(1)+'秒前');}
 else if(e.source==='live'&&e.age!==null){text=known?text+' · '+e.age.toFixed(1)+'秒前':e.lastValue!==null?'前回 '+(e.lastValue===1?'歌唱あり':'歌唱なし')+' · '+e.age.toFixed(1)+'秒前（現在は不明）':text;}
 else if(!known&&!loopback)text='歌唱推定にはMLXローカルサーバーが必要です';
 else if(!known&&isLiveAnalysis()&&!$('liveMLX').checked)text='MLX逐次推論が停止中';
 else if(!known&&isLiveAnalysis()&&liveFailed)text='MLX推論失敗・歌唱は不明';
 if(isLiveAnalysis()&&fastFailed){text+=' · 高速推論失敗（'+fastError.slice(0,140)+'）';detail.title=fastError;}else detail.title='';
 detail.textContent=label+' · '+text;
}
function updateLiveUI(){
 const active=isLiveAnalysis(),el=$('liveDetails'),retry=$('retryMLX');el.hidden=!active;retry.hidden=!active||!liveFailed||!$('liveMLX').checked;
 if(!active)return;
 const parts=[onlineStructure.label,'区間変化 '+Math.round(onlineStructure.novelty*100)+'%','反復類似度 '+Math.round(onlineStructure.repeat*100)+'%'];
 if(onlineStructure.repeatActive&&onlineStructure.match!==null)parts.push('約'+Math.round(onlineStructure.match)+'秒付近に類似');
 if(!loopback)parts.push('MLXはローカルサーバー起動時のみ');
 else if(!$('liveMLX').checked)parts.push('MLX停止中');
 else if(liveFailed)parts.push(liveModelStatus,liveModelError.split('\n').filter(Boolean).at(-1)?.slice(0,180)||'');
 else if(liveEstimate){const age=Math.max(0,livePCM.end-liveEstimate.at);parts.push(liveModelStatus,(SECTION_LABELS[liveEstimate.label]||liveEstimate.label||'区間不明')+'の窓内推定（'+age.toFixed(1)+'秒前'+(age>6?'・参考のみ':'')+'）');}
 else parts.push(livePCM.duration<24?'MLX用の音声文脈 '+livePCM.duration.toFixed(0)+'/24秒':liveModelStatus);
 el.textContent=parts.filter(Boolean).join(' · ');el.title=liveModelError;
}
$('liveMLX').disabled=!loopback;$('liveMLX').checked=loopback;
$('liveMLX').onchange=()=>{liveEstimate=null;liveVocalTrack=null;liveVocalWindow=null;vocalEvidence={value:null};lastVocalBoundary=-100;liveGeneration++;liveFailed=false;liveLastRequest=-Infinity;liveModelStatus='待機';liveModelError='';};
$('retryMLX').onclick=()=>{liveFailed=false;liveLastRequest=-Infinity;liveModelError='';if(!liveCapture&&source)void startCapture(source,structureToken);else void maybeInferLive();};
$('analysisMode').onchange=()=>{if(mode==='file')status('解析方式は次に開く音源から適用されます。');};
async function setupAudio(){
 if(!context)context=new (window.AudioContext||window.webkitAudioContext)();
 if(context.state==='suspended')await context.resume();
 return context;
}
function disconnect(){
 stopCapture();
 if(deviceMonitorGain){try{deviceMonitorGain.disconnect()}catch{}deviceMonitorGain=null;}
 if($('monitorDevice')){$('monitorDevice').checked=false;$('monitorDevice').disabled=true;}
 if(source)try{source.disconnect()}catch{}
 if(analyser)try{analyser.disconnect()}catch{}
 if(activeStream){for(const t of activeStream.getTracks())t.stop();activeStream=null}
 audio.pause();source=null;analyser=null;detector=null;
}
function setMode(value){
 mode=value;structureToken++;structureContext=null;previousSection=null;
 $('demoMode').setAttribute('aria-pressed',String(value==='demo'));
 $('scenario').hidden=value!=='demo';$('nextSection').hidden=value!=='demo';
 $('player').hidden=value!=='file';
 $('fileLabel').classList.toggle('on',value==='file');$('screenInput').setAttribute('aria-pressed',String(value==='screen'));
 $('sourceLabel').textContent=value==='demo'?'おためし':value==='file'?'音楽ファイル':'システム音声';
 resetModel();renderStructureRibbon();
}
function setStructure(raw,source){
 const duration=Number.isFinite(audio.duration)?audio.duration:raw.duration;
 const map=new MusicStructure(raw,duration??Infinity,source);
 if(source!=='acoustic'&&acousticMap)map.addProfiles(acousticMap);
 structureMap=map;if(raw.vocal_activity)fileVocalTrack=parseVocalTrack(raw.vocal_activity);previousSection=null;structureContext=null;structureRibbonKey='';
 // A timing map replaces estimated phase, so old samples cannot be mixed with it.
 resetModel();
 structureStatus=source==='allin1'?'All-In-One のモデル解析':source==='imported'?'読み込んだ構造JSON':'音響反復・区間推定（暫定）';
 renderStructureRibbon();
}
async function analyzeLocalFile(file,token){
 const ac=await setupAudio();
 const decoded=await ac.decodeAudioData(await file.arrayBuffer());
 if(token!==structureToken)return null;
 if(decoded.duration<1)throw new Error('解析するには音声が短すぎます');
 if(decoded.duration>1200)throw new Error('暫定構造解析は20分までです');
 const sr=Math.min(11025,decoded.sampleRate),ratio=decoded.sampleRate/sr;
 const frames=Math.floor(decoded.duration*sr),pcm=new Float32Array(frames);
 const channels=Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i));
 for(let i=0;i<frames;i++){
   const a=Math.floor(i*ratio),b=Math.min(decoded.length,Math.max(a+1,Math.floor((i+1)*ratio)));
   let v=0;for(const ch of channels)for(let j=a;j<b;j++)v+=ch[j];pcm[i]=v/((b-a)*channels.length);
 }
 const workerSrc='const analyzePCM='+analyzePCM.toString()+'; self.onmessage=e=>{try{self.postMessage({result:analyzePCM(e.data.pcm,e.data.sr)})}catch(err){self.postMessage({error:String(err)})}}';
 const url=URL.createObjectURL(new Blob([workerSrc],{type:'application/javascript'}));
 return new Promise((resolve,reject)=>{
  const worker=new Worker(url);
  const cleanup=()=>{worker.terminate();URL.revokeObjectURL(url)};
  worker.onmessage=e=>{cleanup();e.data.error?reject(new Error(e.data.error)):resolve(e.data.result)};
  worker.onerror=e=>{cleanup();reject(new Error(e.message||'Workerが停止しました'))};
  worker.postMessage({pcm,sr},[pcm.buffer]);
 });
}
async function tryModel(file,token){
 if(!loopback)return;
 try{
  const health=await fetch('/api/status');if(!health.ok)return;
  const info=await health.json();if(!info.available||token!==structureToken)return;
  structureStatus='All-In-Oneで解析中・暫定マップを再生';
  const result=await fetch('/api/analyze?format='+encodeURIComponent(file.name.split('.').pop().toLowerCase()),{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});
  if(!result.ok){const error=await result.json().catch(()=>({}));throw new Error(error.error||'HTTP '+result.status);}
  const raw=await result.json();
  if(token!==structureToken||mode!=='file')return;
  if(raw.vocal_activity)fileVocalTrack=parseVocalTrack(raw.vocal_activity);
  if(raw.structure_error){structureStatus='歌唱推定あり・構造は暫定解析';status('歌唱推定を反映しました・構造推定は失敗');$('status').title=raw.structure_error;return;}
  setStructure(raw,'allin1');status('All-In-Oneの区間・拍・歌唱推定に切り替えました');
 }catch(e){if(token===structureToken){structureStatus='モデル解析失敗・暫定マップ';status('モデル解析を完了できません: '+(e.message.split('\n').filter(Boolean).at(-1)||'不明').slice(0,180));$('status').title=e.message}}
}
function renderStructureRibbon(){
 const el=$('structureRibbon');el.replaceChildren();
 const map=mode==='file'?structureMap:null;
 if(!map){el.hidden=true;$('structureCaption').textContent=mode==='demo'?'無音デモの仮想区間':isLiveAnalysis()?'リアルタイムで展開・反復を推定':'音源選択後に構造を解析';return}
 el.hidden=false;
 const total=Math.max(.1,map.duration);
 for(const section of map.segments){
  const b=document.createElement('button');b.dataset.index=section.index;
  b.style.flex=String(Math.max(.001,(section.end-section.start)/total));
  b.className='segment '+(section.label==='chorus'||section.label==='chorus_candidate'?'chorus':'');
  b.title=map.label(section)+' · '+section.start.toFixed(1)+'s – '+section.end.toFixed(1)+'s';
  b.textContent=map.label(section);b.onclick=()=>{audio.currentTime=section.start};el.append(b);
 }
 $('structureCaption').textContent=structureStatus+' · クリックで区間へ移動';
}
function connect(sourceNode,monitor){
 analyser=context.createAnalyser();analyser.fftSize=2048;analyser.smoothingTimeConstant=.06;
 source=sourceNode;source.connect(analyser);if(monitor)analyser.connect(context.destination);
 detector=new AudioFeatures(analyser,context.sampleRate);
 if(isLiveAnalysis())void startCapture(sourceNode,structureToken);
}
$('demoMode').onclick=()=>{disconnect();setMode('demo');renderStructureRibbon();playing=true;status('音なしのおためし中。曲を開くと、その曲に合わせて動きます。')};
$('file').onchange=async e=>{
 const f=e.target.files[0];if(!f)return;
 try{
  disconnect();await setupAudio();
  if(fileURL)URL.revokeObjectURL(fileURL);
  audio.src=fileURL=URL.createObjectURL(f);
  structureMap=null;acousticMap=null;fileVocalTrack=null;fileAnalysisMode=$('analysisMode').value;setMode('file');const token=structureToken;
  if(!mediaSource)mediaSource=context.createMediaElementSource(audio);connect(mediaSource,true);
  if(fileAnalysisMode==='live'){
   if(importedStructure)setStructure(importedStructure,'imported');
   structureStatus='リアルタイム解析';playing=true;await audio.play();status(f.name);return;
  }
  playing=false;structureStatus='音源全体を解析中…';status(f.name+' · 反復・区間境界を解析中');renderStructureRibbon();
  try{
   const raw=await analyzeLocalFile(f,token);
   if(token!==structureToken||mode!=='file')return;
   if(raw){acousticMap=new MusicStructure(raw,raw.duration,'acoustic');setStructure(raw,'acoustic');}
   if(importedStructure){setStructure(importedStructure,'imported');}
  }catch(e){if(token!==structureToken||mode!=='file')return;structureStatus='暫定解析失敗・リアルタイム推定';status('構造解析をスキップ: '+e.message)}
  if(token!==structureToken||mode!=='file')return;
  if(!importedStructure)void tryModel(f,token);
  playing=true;await audio.play();status(f.name+' · '+structureStatus);
 }catch(err){playing=false;status('音源を再生できません: '+err.message)}
};
$('structureFile').onchange=async e=>{
 const f=e.target.files[0];if(!f)return;
 try{
  const raw=JSON.parse(await f.text());new MusicStructure(raw,Infinity,'allin1');importedStructure=raw;
  if(mode==='file'){setStructure(raw,'imported');status('読み込んだ区間・拍データを使用しています。曲が一致していることを確認してください。')}
  else status('構造JSONを読み込みました。対応する音源を開いてください。');
 }catch(err){status('構造JSONを読み込めません: '+err.message)}
};
$('clearStructure').onclick=()=>{importedStructure=null;fileVocalTrack=null;$('structureFile').value='';if(mode==='file'&&acousticMap){structureMap=acousticMap;structureStatus='音響反復・区間推定（暫定）';resetModel();renderStructureRibbon();}else{structureMap=null;structureStatus='リアルタイム区間推定';resetModel();renderStructureRibbon();if(isLiveAnalysis()&&!liveCapture&&source)void startCapture(source,structureToken)}};
$('cueFile').onchange=async e=>{
 const f=e.target.files[0];if(!f)return;
 try{
   const text=await f.text();knownCueData=f.name.toLowerCase().endsWith('.json')?parseCueJSON(text):parseLRC(text);
   cueFileName=f.name;$('cueFileStatus').textContent=cueFileName+' · '+knownCueData.events.length+'件';$('clearCue').hidden=false;
   status(mode==='file'?'指定キューを使用中（歌詞なしの推定も利用可能）':'音楽ファイルを開くと指定キューが有効になります');
 }catch(err){status('キューファイルを読み込めません: '+err.message)}
};
$('clearCue').onclick=()=>{knownCueData={lines:[],events:[]};cueFileName='';$('cueFile').value='';$('cueFileStatus').textContent='任意・指定なし';$('clearCue').hidden=true;status('歌詞なしの推定に戻しました。')};
$('screenInput').onclick=async()=>{
 if(!navigator.mediaDevices?.getDisplayMedia){status('このブラウザはシステム音声共有に非対応です。音楽ファイルを開くか入力デバイスを選んでください。');return}
 const token=structureToken;let stream;
 $('screenInput').disabled=true;
 try{
  stream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
  if(token!==structureToken){stream.getTracks().forEach(t=>t.stop());return}
  if(!stream.getAudioTracks().some(t=>t.readyState==='live')){stream.getTracks().forEach(t=>t.stop());status('有効な音声トラックがありません。音声共有またはOSの画面・システム音声収録の権限を確認してください。');return}
  await setupAudio();if(token!==structureToken){stream.getTracks().forEach(t=>t.stop());return}
  disconnect();activeStream=stream;stream.getVideoTracks().forEach(t=>t.enabled=false);
  setMode('screen');connect(context.createMediaStreamSource(stream),false);playing=true;
  status('共有音声を解析中（映像は表示・保存しません）');
  for(const t of stream.getTracks())t.addEventListener('ended',()=>{if(mode==='screen'&&activeStream===stream){disconnect();setMode('demo');renderStructureRibbon();playing=true;status('音声共有を終了しました。')}},{once:true});
 }catch(err){stream?.getTracks().forEach(t=>t.stop());if(activeStream===stream){disconnect();setMode('demo');playing=true;}status('音声共有を開始できません: '+err.message)}
 finally{$('screenInput').disabled=false;}
};
window.addEventListener('pagehide',()=>disconnect(),{once:true});
audio.addEventListener('play',()=>{if(mode==='file')playing=true});
audio.addEventListener('pause',()=>{if(mode==='file')playing=false});
audio.addEventListener('ended',()=>{if(mode==='file')playing=false});
audio.addEventListener('seeking',()=>{if(mode==='file')resetModel()});
$('toggle').onclick=async()=>{
 if(mode==='file'){if(audio.paused){try{await setupAudio();await audio.play()}catch(e){status(e.message)}}else audio.pause()}
 else {playing=!playing;if(mode==='screen'&&playing)resetModel();}
};
$('reset').onclick=()=>{if(mode==='file')audio.currentTime=0;resetModel();};
$('scenario').onchange=()=>{if(mode==='demo'){pendingPreset={preset:$('scenario').value,at:Math.ceil(beat+.02)};playing=true;}};
$('nextSection').onclick=()=>{
 if(mode!=='demo')return;
 const order=['quiet','groove','melodic','build','peak','drop'];
 const next=order[(order.indexOf(scene)+1)%order.length];
 $('scenario').value=next;pendingPreset={preset:next,at:Math.ceil(beat+.02)};playing=true;
};
// A held cue lets each gesture run long enough to be recognised; automatic cues are unchanged.
const PREVIEW_HOLD={reach:1.6,wave:3.5,clap:3.5,fist:3.5,cheer:2.5};
const previewGroups=[['ノリ',['rest','sway','bounce']],['しぐさ',['wave','reach','fist','clap','cheer','jump','none']],['表情',['immersed','sing']]];
for(const [name,ids] of previewGroups){
 const group=document.createElement('div'),title=document.createElement('h2');group.className='pose-group';title.textContent=name;group.append(title);$('previews').append(group);
for(const id of ids){
 const b=document.createElement('button');b.className='pill';b.textContent=id==='none'?'手を休める':LABEL[id];b.dataset.id=id;b.onclick=()=>{if(CUE_GESTURES.includes(id)){muteCueUntil=-1;manualCue={at:Math.ceil(beat+.55),unit:'beat',gesture:id,kind:'manual',text:LABEL[id],...(PREVIEW_HOLD[id]?{hold:PREVIEW_HOLD[id]}:{})};}
 else{manualCue=null;if(id==='none')muteCueUntil=beat+8;policy.preview(id,beat);}if(mode==='demo')playing=true;else if(!playing){status('再生を再開すると動作を確認できます。')}};
 group.append(b);
}
}
const previewButtons=[...$('previews').querySelectorAll('button')];
const layerNodes={};
for(const l of layers){
 const el=document.createElement('div');el.className='layer';
 el.innerHTML='<span class="layer-name">'+layerNames[l]+'</span><strong>なし</strong><span class="layer-duration"></span><div class="remaining"><b></b></div>';
 $('layers').append(el);layerNodes[l]=el;
}
function updatePressed(cue){
 for(const b of previewButtons)b.setAttribute('aria-pressed',String(b.dataset.id===cue?.gesture||!(cue&&b.dataset.id==='none')&&layers.some(l=>l==='reaction'?policy.reaction?.id===b.dataset.id:policy.layers[l].id===b.dataset.id)));
}
const rows=[...document.querySelectorAll('.state-row')];
function updateUI(){
 for(const row of rows){
  const val=clamp(state[row.dataset.state]||0)*100;
  row.querySelector('b').style.width=val+'%';row.querySelector('output').value=String(Math.round(val));
 }
 for(const l of layers){
  const el=layerNodes[l],cue=cueState.active;
  const cueForLayer=cue&&(cue.gesture==='jump'?l==='reaction':l==='gesture');
  const action=cueForLayer?{id:cue.gesture,start:cue.start,end:cue.end}:l==='reaction'?policy.reaction:policy.layers[l],id=action?.id||'none';
  el.querySelector('strong').textContent=LABEL[id]||id;
  const left=cueForLayer?cue.remaining:action?Math.max(0,action.end-beat):0;
  el.querySelector('.layer-duration').textContent=action&&action.id!=='none'?left.toFixed(1)+(cueForLayer&&cue.unit==='second'?'秒':'拍'):'—';
  el.querySelector('b').style.width=(action?clamp(left/Math.max(.1,action.end-action.start))*100:0)+'%';
 }
 const current=cueState.active?.gesture||(policy.reaction&&beat>=policy.reaction.start?policy.reaction.id:policy.layers.gesture.id!=='none'?policy.layers.gesture.id:policy.layers.groove.id);
 const cue=cueState.active,next=cueState.next;
 $('cueText').textContent=cue?cue.text:next?'次の合図：'+next.text:mode==='demo'?'曲の区間を聴いています':structureContext?.next?'次の区間：'+structureMap.label(structureContext.next):'音楽を聴いています';
 $('cueMeta').textContent=cue?((cue.precision==='demo'?'仮想'+CUE_KIND_LABEL[cue.kind]:CUE_KIND_LABEL[cue.kind]||'合図')+' → '+LABEL[cue.gesture]+(cue.phase==='prepare'?' · 準備':cue.phase==='hit'?' · アクセント':' · 戻る')):mode==='demo'?'曲の雰囲気から動きを選んでいます':structureContext?.next?'あと '+structureContext.untilNext.toFixed(1)+'秒 · 行動は音楽的特徴から選択':knownCueData.events.length&&mode==='file'?'指定キューで同期':'現在の音楽的特徴から行動を選択';
 $('cueDisplay').classList.toggle('active',!!cue);
 $('cueWeight').style.width=(cue?cue.weight*100:0)+'%';
 $('actionTitle').textContent=LABEL[current];
 $('bpm').textContent=Math.round(bpm)+' BPM';
 const bar=mode==='file'&&structureMap?structureMap.barAt(audio.currentTime):{bar:Math.floor(beat/4)+1,beat:Math.floor(beat)%4};
 $('bar').textContent=(mode==='demo'||mode==='file'&&structureMap?.source!=='acoustic'&&structureMap?'小節 ':'仮小節 ')+String(bar.bar).padStart(2,'0');
 $('confidence').textContent=mode==='demo'?'4拍子のシミュレーション':mode==='file'&&structureMap?structureStatus:'簡易拍推定 · '+Math.round(confidence*100)+'%';
 updateVocalUI();
 $('sceneLabel').textContent=mode==='demo'?scenes[scene]:structureContext?.current?structureMap.label(structureContext.current):isLiveAnalysis()?onlineStructure.label:(features.presence>.15?'聴いています':'音を待っています');
 updateLiveUI();
 $('structureCaption').textContent=mode==='file'&&structureMap?structureStatus+' · クリックで区間へ移動':isLiveAnalysis()?'リアルタイムで展開・反復を推定':mode==='demo'?'無音デモの仮想区間':'音源を選択すると区間を解析します';
 if(mode==='file'&&structureMap){for(const b of $('structureRibbon').children)b.classList.toggle('on',Number(b.dataset.index)===structureContext?.current?.index);}
 [...$('beatDots').children].forEach((e,j)=>{e.classList.toggle('on',j===mod(bar.beat,4)&&mod(beat,1)<.42)});
 $('transportMeta').textContent='拍 '+String(Math.floor(beat)+1).padStart(3,'0')+(mode==='demo'&&demoPreset==='auto'?' / '+DEMO_LENGTH:'');
 const event=policy.lastTransition;
 $('transitionLabel').textContent=pendingPreset?'次の拍で展開を切替':event?((TRANSITION_LABEL[event.kind]||'区間変化')+' · '+(event.source==='demo'?'デモ境界':event.source==='allin1'?'All-In-One':event.source==='acoustic'?'音響推定':event.source==='imported'?'構造JSON':'リアルタイム推定')):'展開の変化を待機中';
 $('transitionLabel').classList.toggle('highlight',!!event&&beat-event.beat<2);
 const toggleLabel=playing?'一時停止':'再生';if($('toggle').getAttribute('aria-label')!==toggleLabel){$('toggle').setAttribute('aria-label',toggleLabel);$('toggle').title=toggleLabel;$('toggle').dataset.playing=String(playing);}
 const failed=!$('retryMLX').hidden||!$('retryVocal').hidden;$('openDetails').classList.toggle('alert',failed);$('openDetails').title=failed?'推論に失敗しました。軽量解析で続けています':'';
 const l=$('scoreLayer').value,scores={...(policy.scores[l]||{})};
 const cueSelected=cue&&(cue.gesture==='jump'?l==='reaction':l==='gesture');
 const selected=cueSelected?cue.gesture:l==='reaction'?policy.reaction?.id:policy.layers[l].id;
 if(cueSelected){scores[cue.gesture]=1;}
 
 if($('details').hidden)return updatePressed(cue);
 const list=$('scoreList');list.replaceChildren();
 Object.entries(scores).sort((a,b)=>b[1]-a[1]).forEach(([id,v])=>{
  const el=document.createElement('div');el.className='score-row'+(selected===id?' active':'');
  el.innerHTML='<span>'+LABEL[id]+'</span><div class="meter"><b style="width:'+clamp(v)*100+'%"></b></div><span class="small">'+Math.round(v*100)+'</span>';list.append(el)
 });
 updatePressed(cue);
}
// ---- Explicit native audio-device fallback -----------------------------------
if(nativeWindow){
 $('nativeAudioDevices').hidden=false;
 $('scanDevices').onclick=async()=>{
  let permission;
  try{
   permission=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
   const devices=await navigator.mediaDevices.enumerateDevices();
   for(const [id,kind,empty] of [['inputDevice','audioinput','入力を選択'],['outputDevice','audiooutput','システム既定']]){
    const el=$(id),selected=el.value;el.replaceChildren(new Option(empty,''));
    for(const [i,device] of devices.filter(d=>d.kind===kind).entries()){
     if(device.deviceId==='default')continue;
     el.add(new Option(device.label||((kind==='audioinput'?'入力 ':'出力 ')+(i+1)),device.deviceId));
    }
    if([...el.options].some(o=>o.value===selected))el.value=selected;
   }
  }catch(err){status('デバイスを取得できません: '+err.message)}
  finally{permission?.getTracks().forEach(track=>track.stop())}
 };
 $('useDevice').onclick=async()=>{
  const id=$('inputDevice').value;if(!id)return status('入力デバイスを選んでください');
  const token=structureToken;let stream;$('useDevice').disabled=true;
  try{
   stream=await navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:id},echoCancellation:false,noiseSuppression:false,autoGainControl:false},video:false});
   if(!stream.getAudioTracks().some(t=>t.readyState==='live'))throw new Error('入力音声がありません');
   await setupAudio();if(token!==structureToken){stream.getTracks().forEach(track=>track.stop());return;}
   disconnect();activeStream=stream;setMode('screen');connect(context.createMediaStreamSource(stream),false);playing=true;
   $('sourceLabel').textContent='入力デバイス';$('screenInput').setAttribute('aria-pressed','false');
   deviceMonitorGain=context.createGain();deviceMonitorGain.gain.value=0;source.connect(deviceMonitorGain);deviceMonitorGain.connect(context.destination);
   $('monitorDevice').disabled=false;status('入力デバイスを解析中');
   for(const track of stream.getTracks())track.addEventListener('ended',()=>{if(activeStream===stream){disconnect();setMode('demo');playing=true;status('入力デバイスの接続を終了しました')}},{once:true});
  }catch(err){stream?.getTracks().forEach(track=>track.stop()); if(activeStream===stream){disconnect();setMode('demo');playing=true;}status('入力デバイスに接続できません: '+err.message)}
  finally{$('useDevice').disabled=false;}
 };
 $('monitorDevice').onchange=()=>{if(deviceMonitorGain)deviceMonitorGain.gain.value=$('monitorDevice').checked?1:0;};
 $('outputDevice').onchange=async()=>{
  try{const ac=await setupAudio();if(typeof ac.setSinkId!=='function')throw new Error('この環境は出力先変更に非対応です');await ac.setSinkId($('outputDevice').value);}
  catch(err){status('出力先を設定できません: '+err.message);}
 };
}

// ---- Window chrome -----------------------------------------------------------
function showDetails(open){
 $('details').hidden=!open;$('openDetails').setAttribute('aria-expanded',String(open));
 (open?$('closeDetails'):$('openDetails')).focus();
}
$('openDetails').onclick=()=>showDetails($('details').hidden);
$('closeDetails').onclick=()=>showDetails(false);
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&!$('details').hidden)return showDetails(false);
 if(e.key===' '&&!e.target.closest('button,select,input,audio,label')){e.preventDefault();$('toggle').click();}
});
// Always-on-top window (Chromium). The same canvas moves, so nothing restarts.
const nextFrame=()=>(mini||window).requestAnimationFrame(tick);
if(nativeWindow){
 document.documentElement.dataset.native='true';
 $('nativeQuit').hidden=false;$('nativeQuit').onclick=()=>nativeWindow.quit();
 $('miniWindow').hidden=false;
 $('nativePause').onclick=()=>$('toggle').click();
 let ignoreMouse=false,drag=null,busy=false;
 function setIgnore(ignore){
  if(ignore===ignoreMouse)return;ignoreMouse=ignore;nativeWindow.setIgnoreMouse(ignore);
 }
 function onSprite(e){
  const r=stage.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>=r.right||e.clientY<r.top||e.clientY>=r.bottom||!r.width||!r.height)return false;
  // In compact mode the canvas is transparent except for the drawn mascot.
  const x=Math.floor((e.clientX-r.left)*stage.width/r.width),y=Math.floor((e.clientY-r.top)*stage.height/r.height);
  try{return ctx.getImageData(x,y,1,1).data[3]>16;}catch{return true;}
 }
 function interactive(e){return Boolean(e.target?.closest('.top-actions'))||onSprite(e);}
 document.addEventListener('mousemove',e=>{
  if(!nativeCompact)return;
  if(drag){nativeWindow.moveWindowBy(e.screenX-drag.x,e.screenY-drag.y);drag={x:e.screenX,y:e.screenY};return;}
  setIgnore(!interactive(e));
 });
 stage.addEventListener('pointerdown',e=>{
  if(!nativeCompact||e.button!==0||!onSprite(e))return;
  drag={x:e.screenX,y:e.screenY};setIgnore(false);
  stage.setPointerCapture(e.pointerId);e.preventDefault();
 });
 for(const name of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(name,()=>{drag=null;});
 document.addEventListener('mouseleave',()=>{if(nativeCompact&&!drag)setIgnore(true);});
 $('miniWindow').onclick=async()=>{
  if(busy)return;busy=true;
  try{
   if(!$('details').hidden)showDetails(false);
   const next=!nativeCompact;
   const result=await nativeWindow.setCompact(next);
   nativeCompact=result.compact;
   ignoreMouse=false;nativeWindow.setIgnoreMouse(false);drag=null;
   document.documentElement.toggleAttribute('data-compact',nativeCompact);
   $('miniWindow').textContent=nativeCompact?'通常画面':'小窓で表示';
   $('nativePause').hidden=!nativeCompact;
   stage.title=nativeCompact?'ドラッグで移動':'';
  }catch(err){status('小窓に切り替えられません: '+err.message)}
  finally{busy=false;}
 };
}
else if('documentPictureInPicture' in window){
 $('miniWindow').hidden=false;
 $('miniWindow').onclick=async()=>{
  if(mini){mini.close();return}
  try{
   const win=await documentPictureInPicture.requestWindow({width:320,height:330});
   win.document.documentElement.lang='ja';win.document.title='Beat Mascot';
   win.document.body.style.cssText='margin:0;height:100vh;overflow:hidden;background:#86b0a6';
   win.document.body.append(stage);stage.style.cssText='display:block;width:100%;height:100%;cursor:pointer';
   stage.onclick=()=>$('toggle').click();stage.title='クリックで再生・一時停止';
   mini=win;$('miniWindow').textContent='小窓を閉じる';
   // The pending frame belongs to the page and may be throttled: restart on the mini window.
   cancelAnimationFrame(frame);frame=nextFrame();
   win.addEventListener('pagehide',()=>{
    mini=null;$('stageArea').prepend(stage);stage.style.cssText='';stage.onclick=null;stage.title='';$('miniWindow').textContent='小窓で表示';frame=nextFrame();
   },{once:true});
  }catch(err){status('小窓を開けません: '+err.message)}
 };
}
function tick(){
 if(nativeCompact)$('nativePause').textContent=playing?'一時停止':'再開';
 const now=performance.now();
 let dt=clamp((now-prev)/1000,0,.075);prev=now;
 if(playing){
  elapsed+=dt;
  if(mode==='demo'){
   features=demoAt(beat,demoPreset);bpm=features.bpm;
   beat+=dt*bpm/60;confidence=1;
   if(pendingPreset&&beat>=pendingPreset.at){demoPreset=pendingPreset.preset;demoEpoch=beat;pendingPreset=null;}
   features=demoAt(beat,demoPreset);scene=features.name;
  }else if(detector){
   clock.tick(dt);features=detector.tick(dt,elapsed,clock);
   if(mode==='file'&&structureMap){
     structureContext=structureMap.contextAt(audio.currentTime);
     beat=structureContext.beat;bpm=structureMap.bpm;confidence=structureMap.source!=='acoustic'?.85:.65;
   }else{beat=Math.max(beat,clock.beat);confidence=clock.confidence;bpm=60/clock.period;}
  }
  vocalEvidence=currentVocalEvidence();
  features={...features,vocalPresence:vocalEvidence.value};
  state=listener.tick(dt,features,beat);
  const vocalChange=mode==='demo'?null:vocalTransition();
  let transition;
  if(mode==='file'&&structureContext?.current){
   const sec=structureContext.current;
   if(previousSection!==null&&previousSection!==sec.index){transition={beat,kind:'structure',label:sec.label,confidence:structureMap.source!=='acoustic'?.85:.55,source:structureMap.source};}
   previousSection=sec.index;
  }else {
   transition=mode==='demo'?sectionDetector.demo(beat,features):sectionDetector.live(beat,features,confidence);
   if(isLiveAnalysis()&&detector?.fingerprint){
    const evidence=onlineStructure.observe(elapsed,detector.fingerprint,features.presence);
    if(!transition&&evidence&&confidence>.35)transition={...evidence,beat};
    // Recent interior model boundary is additional evidence, never a command;
    // stale/crop-edge boundaries are not replayed as gestures.
    const model=liveEstimate&&livePCM.end-liveEstimate.boundary;
    if(!transition&&liveEstimate?.canReevaluate&&liveEstimate.boundary!==null&&model>=0&&model<=3&&liveEstimate.boundary>lastModelBoundary+4&&confidence>.4&&(onlineStructure.novelty>.14||features.build>.3)){
     lastModelBoundary=liveEstimate.boundary;transition={beat,kind:'structure',source:'rolling-mlx',confidence:.65};
    }
    if(!transition)transition=vocalChange;
    if(transition&&beat-lastLiveTransition<4)transition=null;
    if(transition)lastLiveTransition=beat;
   }
  }
  if(!transition&&mode==='file'&&structureMap)transition=vocalChange;
  if(transition){transitionEvents.push(transition);transitionEvents=transitionEvents.slice(-32);}
  const localTime=mode==='file'?audio.currentTime:elapsed;
  if(mode==='demo'){
    cueState=cueAt([],beat);
  }else{
    // Timed annotations are an optional override; the default requires only audio.
    phraseDetector.tick(localTime,dt,features,state); // diagnostic only; no accent-to-arm mapping
    if(mode==='file'&&structureContext?.next&&structureContext.current?.profile&&structureContext.next.profile){
      const a=structureContext.current.profile,n=structureContext.next.profile;
      const gain=Math.max(0,(n.energy??0)-(a.energy??0));
      const pulseGain=Math.max(0,(n.pulse??0)-(a.pulse??0));
      const desire=.34*state.arousal+.23*state.groove+.23*state.anticipation+.42*gain+.15*pulseGain;
      const upcoming=structureContext.next.start;
      if(!plannedStructureCue&&structureContext.untilNext<.40&&structureContext.untilNext>.09&&gain>.18&&desire>.67&&upcoming-lastStructureJump>8){
         plannedStructureCue={at:upcoming,unit:'second',gesture:'jump',kind:'section',text:'展開への期待と高揚',precision:'estimated'};
         lastStructureJump=upcoming;
      }
    }
    if(plannedStructureCue&&localTime>cueTiming(plannedStructureCue).end)plannedStructureCue=null;
    const timeline=mode==='file'&&knownCueData.events.length?knownCueData.events:plannedStructureCue?[plannedStructureCue]:[];
    cueState=cueAt(timeline,localTime);
  }
  if(manualCue){
    const manual=cueAt([manualCue],beat);
    if(manual.active)cueState={active:manual.active,next:cueState.next};
    if(beat>cueTiming(manualCue).end)manualCue=null;
  }
  if(beat<muteCueUntil)cueState={active:null,next:cueState.next};
  const cue=cueState.active;
  if(cue){
    const key=cue.kind+':'+cue.at+':'+cue.gesture;
    if(cue.position>=cue.impact&&key!==lastCueKey){
      lastCueKey=key;cueMarkers.push({beat,gesture:cue.gesture});cueMarkers=cueMarkers.slice(-64);
    }
  }
  // A boundary opens a decision opportunity, not a prescribed pose.
  const profile=structureContext?.current?.profile;
  const decisionFeatures=transition&&profile?{...features,energy:lerp(features.energy,profile.energy??features.energy,.35),pulse:lerp(features.pulse,profile.pulse??features.pulse,.35),melody:lerp(features.melody,profile.melody??features.melody,.25)}:features;
  policy.tick(beat,decisionFeatures,state,confidence,transition,{suppressAutoReaction:cue?.gesture==='jump'||!!plannedStructureCue});
  const target=poseAt(policy,beat,state,elapsed,cue);
  for(const k of Object.keys(pose)){if(typeof target[k]!=='number')pose[k]=target[k];else pose[k]=follow(pose[k],target[k],dt,k==='y'?.025:/^(arm|elbow|wrist|fore)/.test(k)?.03:cueState.active?.035:.065);}
  if(beat-lastSample>=.25){lastSample=beat;samples.push({b:beat,groove:policy.layers.groove.id,gesture:cueState.active&&cueState.active.gesture!=='jump'?cueState.active.gesture:policy.layers.gesture.id,reaction:cueState.active?.gesture==='jump'?'jump':policy.reaction&&beat>=policy.reaction.start?policy.reaction.id:'none',expression:policy.layers.expression.id});samples=samples.filter(s=>s.b>beat-17);}
 }
 drawMascot();if(!$('details').hidden)drawHistory();
 if(now-prevUI>100){prevUI=now;updateUI();}
 frame=nextFrame();
}
if(reducedMotion)playing=false;
let frame=nextFrame();
