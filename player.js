/* Streamora own player. Runs inside a sandboxed iframe (player.html).
   The iframe sandbox has no allow-popups and no allow-top-navigation, so no
   player button, stream error or script can open a popup tab or move the
   parent page. Fullscreen and close go through the parent page. */
'use strict';
const API_PRIMARY='https://db.hls.lol/3',API_FALLBACK='https://api.cinewave.qzz.io/api/tmdb';
const SOURCE_ORDER=['orion','kisskh','hls'];
const SOURCE_LABELS={orion:'Orion server',kisskh:'KissKH server',hls:'HLS index'};
const $=s=>document.querySelector(s);
const playerModal=$('#playerModal'),videoEl=$('#ownVideo'),playerMsg=$('#playerMessage'),seekBar=$('#seekBar');
let hls=null,idleTimer=null,failTimer=null,playCtx=null,triedSources=new Set(),activeSource=null,playToken=0,seeking=false,serverUnreachable=false;

/* Defence in depth: the sandbox already blocks popups and top navigation. */
window.open=()=>null;
document.addEventListener('click',e=>{
  const a=e.target&&e.target.closest?e.target.closest('a[href]'):null;
  if(!a)return;
  const href=a.getAttribute('href')||'';
  if(href.startsWith('#'))return;
  let u=null;try{u=new URL(href,location.href)}catch{}
  if(!u||u.origin!==location.origin){e.preventDefault();e.stopPropagation()}
},true);

async function api(path){
  try{const r=await fetch(API_PRIMARY+path);if(r.status!==429&&r.ok)return r.json()}catch(e){}
  const i=path.indexOf('?'),p=i<0?path:path.slice(0,i),q=i<0?'':path.slice(i);
  const r=await fetch(`${API_FALLBACK}?path=${encodeURIComponent(p)}&query=${encodeURIComponent(q)}`);
  if(!r.ok)throw Error('API unavailable');
  return r.json();
}

function fmtTime(s){
  if(!isFinite(s)||s<0)s=0;
  const h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=Math.floor(s%60);
  return (h?h+':'+String(m).padStart(2,'0'):m)+':'+String(x).padStart(2,'0');
}
function setPlayerStatus(msg){$('#playerStatus').textContent=msg}
function setPlayerMessage(msg){
  if(msg){playerMsg.textContent=msg;playerMsg.classList.remove('hidden')}
  else playerMsg.classList.add('hidden');
}
function wakePlayer(){
  playerModal.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer=setTimeout(()=>{
    if(!videoEl.paused&&!videoEl.ended)playerModal.classList.add('idle');
  },3000);
}
playerModal.addEventListener('mousemove',wakePlayer);
playerModal.addEventListener('touchstart',wakePlayer,{passive:true});

/* --- Source lookup: the backend resolves the source, tests that it really
   plays, and returns a proxied URL that the own player can load. --- */
async function lookupSource(srv,ctx){
  try{
    const p=new URLSearchParams({srv,kind:ctx.kind,id:ctx.id});
    if(ctx.kind==='tv'){p.set('s',ctx.season);p.set('e',ctx.episode)}
    const r=await fetch(`/api/source?${p}`,{cache:'no-store'});
    if(!r.ok)throw Error('HTTP '+r.status);
    const d=await r.json();
    if(d&&d.ok&&d.url)return {key:srv,label:SOURCE_LABELS[srv]||d.label||srv,url:d.url,hls:d.hls};
  }catch(e){serverUnreachable=true;console.info('Source unavailable:',srv,e?.message||e)}
  return null;
}
/* Returns the first source that has a playable stream and was not tried yet. */
async function nextSource(ctx,tried){
  for(const srv of SOURCE_ORDER){
    if(tried.has(srv))continue;
    tried.add(srv);
    const res=await lookupSource(srv,ctx);
    if(res)return res;
  }
  return null;
}

/* --- Playback --- */
function destroyPlayback(){
  if(hls){try{hls.destroy()}catch{}hls=null}
  try{videoEl.pause()}catch{}
  videoEl.removeAttribute('src');
  try{videoEl.load()}catch{}
  seekBar.value=0;seekBar.style.setProperty('--p','0%');
  $('#curTime').textContent='0:00';$('#durTime').textContent='0:00';
  updatePlayBtn();
}
function handleSourceFail(res,reason){
  if(!activeSource||activeSource.key!==res.key)return;
  if(activeSource.key==='live'){
    console.info('Live channel failed:',res.label,reason||'');
    activeSource=null;
    destroyPlayback();
    $('#tryNextSource').classList.add('hidden');
    setPlayerMessage('This channel is not playing right now. Please try another channel.');
    setPlayerStatus('Live channel failed: the stream did not load.');
    return;
  }
  console.info('Source failed:',res.key,reason||'');
  activeSource=null;
  if(hls){try{hls.destroy()}catch{}hls=null}
  videoEl.removeAttribute('src');try{videoEl.load()}catch{}
  setPlayerStatus(`The ${res.label} failed. Trying the next source…`);
  setPlayerMessage('This source failed. Trying the next source…');
  const token=playToken;
  clearTimeout(failTimer);
  failTimer=setTimeout(()=>{if(token===playToken)loadNextSource()},400);
}
function mountSource(res){
  activeSource=res;
  setPlayerMessage('Buffering…');
  setPlayerStatus(`Loading video from ${res.label}…`);
  const url=res.url;
  const fail=reason=>handleSourceFail(res,reason);
  const isHlsUrl=res.hls!==undefined?res.hls:/\.m3u8|\.txt|\/hls3?\b|\/play\//i.test(url);
  if(!isHlsUrl){videoEl.src=url;videoEl.play().catch(()=>{});return}
  if(window.Hls&&Hls.isSupported()){
    hls=new Hls({maxBufferLength:30,enableWorker:true});
    hls.loadSource(url);
    hls.attachMedia(videoEl);
    hls.on(Hls.Events.MANIFEST_PARSED,()=>{videoEl.play().catch(()=>{})});
    hls.on(Hls.Events.ERROR,(_,data)=>{if(data.fatal)fail(data.details||data.type)});
  }else if(videoEl.canPlayType('application/vnd.apple.mpegurl')){
    videoEl.src=url;videoEl.play().catch(()=>{});
  }else fail('HLS is not supported in this browser');
}
async function loadNextSource(){
  if(!playCtx)return;
  const token=++playToken;
  clearTimeout(failTimer);
  $('#tryNextSource').classList.add('hidden');
  setPlayerStatus('Checking configured sources…');
  setPlayerMessage('Finding a playable source…');
  activeSource=null;
  serverUnreachable=false;
  destroyPlayback();
  let res=null;
  try{res=await nextSource(playCtx,triedSources)}catch(e){res=null}
  if(token!==playToken)return;
  if(!res){
    if(serverUnreachable){
      setPlayerMessage('Could not reach the stream server. Check your connection, then press Try again.');
      setPlayerStatus('Source failed: the source request did not answer. Check your connection, then press Try again.');
    }else{
      setPlayerMessage(triedSources.size?'No playable source was found for this title. Please try again later.':'No source is configured for this title.');
      setPlayerStatus(triedSources.size?'Source failed: all configured sources were tried, but none returned a playable stream.':'Source failed: no configured source returned a playable stream.');
    }
    return;
  }
  triedSources.add(res.key);
  mountSource(res);
}
/* Live TV: the server sends an already proxied channel URL. */
async function startLive(ch){
  activeTv=null;
  playCtx={kind:'live'};
  triedSources=new Set();
  ++playToken;clearTimeout(failTimer);clearTimeout(idleTimer);
  $('#playerHeading').textContent=ch.name||'Live TV';
  $('#episodeControls').classList.add('hidden');
  $('#tryNextSource').classList.add('hidden');
  wakePlayer();
  serverUnreachable=false;
  destroyPlayback();
  mountSource({key:'live',live:true,label:ch.name||'Live TV',url:ch.url,hls:true});
}
async function startMovie(m){
  activeTv=null;
  playCtx={kind:'movie',id:m.id};
  triedSources=new Set();
  $('#playerHeading').textContent=m.title||'Now playing';
  $('#episodeControls').classList.add('hidden');
  $('#tryNextSource').classList.add('hidden');
  wakePlayer();
  await loadNextSource();
}

/* --- Own controls --- */
function updatePlayBtn(){$('#btnPlay').textContent=videoEl.paused?'▶':'❚❚'}
function togglePlay(){
  if(!videoEl.src)return;
  if(videoEl.paused)videoEl.play().catch(()=>{});else videoEl.pause();
}
/* Fullscreen is requested on the parent page overlay, so the iframe stays inside it. */
function toggleFullscreen(){
  if(window.parent&&window.parent!==window&&window.parent.streamoraToggleFullscreen){
    window.parent.streamoraToggleFullscreen();return;
  }
  if(document.fullscreenElement)document.exitFullscreen?.();
  else playerModal.requestFullscreen?.().catch(()=>{});
}
function syncVol(){
  $('#btnMute').textContent=videoEl.muted||videoEl.volume===0?'🔇':videoEl.volume<0.5?'🔉':'🔊';
  $('#volRange').value=videoEl.muted?0:videoEl.volume;
}
videoEl.addEventListener('playing',()=>{
  setPlayerMessage(null);
  if(activeSource&&activeSource.live){
    setPlayerStatus(`Playing live: ${activeSource.label}.`);
    $('#tryNextSource').classList.add('hidden');
  }else{
    if(activeSource)setPlayerStatus(`Playing from ${activeSource.label}. If the video does not play, press Try another source.`);
    $('#tryNextSource').classList.remove('hidden');
  }
  updatePlayBtn();wakePlayer();
});
videoEl.addEventListener('waiting',()=>{if(activeSource)setPlayerMessage('Buffering…')});
videoEl.addEventListener('error',()=>{if(activeSource)handleSourceFail(activeSource,'video error')});
videoEl.addEventListener('loadedmetadata',()=>{
  seekBar.max=isFinite(videoEl.duration)?videoEl.duration:0;
  $('#durTime').textContent=fmtTime(videoEl.duration);
});
videoEl.addEventListener('durationchange',()=>{
  seekBar.max=isFinite(videoEl.duration)?videoEl.duration:0;
  $('#durTime').textContent=fmtTime(videoEl.duration);
});
videoEl.addEventListener('timeupdate',()=>{
  $('#curTime').textContent=fmtTime(videoEl.currentTime);
  if(!seeking&&isFinite(videoEl.duration)&&videoEl.duration>0){
    seekBar.value=videoEl.currentTime;
    seekBar.style.setProperty('--p',(videoEl.currentTime/videoEl.duration*100)+'%');
  }
});
videoEl.addEventListener('play',updatePlayBtn);
videoEl.addEventListener('pause',()=>{updatePlayBtn();wakePlayer()});
videoEl.addEventListener('ended',()=>{playerModal.classList.remove('idle');updatePlayBtn()});
videoEl.addEventListener('click',togglePlay);
videoEl.addEventListener('dblclick',toggleFullscreen);
$('#btnPlay').onclick=togglePlay;
$('#btnBack10').onclick=()=>{videoEl.currentTime=Math.max(0,videoEl.currentTime-10);wakePlayer()};
$('#btnFwd10').onclick=()=>{videoEl.currentTime=Math.min(isFinite(videoEl.duration)?videoEl.duration:Infinity,videoEl.currentTime+10);wakePlayer()};
$('#btnFullscreen').onclick=toggleFullscreen;
$('#btnMute').onclick=()=>{videoEl.muted=!videoEl.muted;syncVol()};
$('#volRange').oninput=e=>{videoEl.volume=+e.target.value;videoEl.muted=videoEl.volume===0;syncVol()};
seekBar.addEventListener('pointerdown',()=>seeking=true);
seekBar.addEventListener('pointerup',()=>seeking=false);
seekBar.addEventListener('pointercancel',()=>seeking=false);
seekBar.addEventListener('input',()=>{
  if(!isFinite(videoEl.duration)||!videoEl.duration)return;
  videoEl.currentTime=+seekBar.value;
  seekBar.style.setProperty('--p',(videoEl.currentTime/videoEl.duration*100)+'%');
  $('#curTime').textContent=fmtTime(videoEl.currentTime);
});

/* --- TV playback --- */
let activeTv=null;
async function fillSeasonEpisodes(seasonNumber){
  if(!activeTv)return;
  const select=$('#episodeSelect');
  select.innerHTML='<option>Loading…</option>';
  try{
    const d=await api(`/tv/${activeTv.id}/season/${seasonNumber}`);
    const eps=d.episodes||[];
    select.innerHTML=eps.map(ep=>`<option value="${String(ep.episode_number).replace(/[^0-9]/g,'')}">E${String(ep.episode_number).replace(/[^0-9]/g,'')} · ${String(ep.name||'Episode').replace(/[&<>"']/g,'')}</option>`).join('')||'<option value="1">Episode 1</option>';
  }catch{select.innerHTML='<option value="1">Episode 1</option>'}
}
async function startEpisodePlayback(){
  if(!activeTv)return;
  const s=Number($('#seasonSelect').value||1),e=Number($('#episodeSelect').value||1);
  playCtx={kind:'tv',id:activeTv.id,season:s,episode:e};
  triedSources=new Set();
  $('#playerHeading').textContent=`${activeTv.title||'Now playing'} · S${s} E${e}`;
  $('#tryNextSource').classList.add('hidden');
  wakePlayer();
  await loadNextSource();
}
async function startTv(m){
  activeTv=m;
  $('#playerHeading').textContent=m.title||'Now playing';
  $('#episodeControls').classList.remove('hidden');
  const seasons=m.seasons||[];
  $('#seasonSelect').innerHTML=seasons.map(s=>`<option value="${Number(s.season_number)}">Season ${Number(s.season_number)}</option>`).join('')||'<option value="1">Season 1</option>';
  const first=Number($('#seasonSelect').value||1);
  await fillSeasonEpisodes(first);
  await startEpisodePlayback();
}
$('#seasonSelect').onchange=()=>fillSeasonEpisodes(Number($('#seasonSelect').value));
$('#playEpisodeBtn').onclick=startEpisodePlayback;
$('#tryNextSource').onclick=loadNextSource;

/* --- Stop / close --- */
function stop(){
  playToken++;
  clearTimeout(idleTimer);clearTimeout(failTimer);
  playCtx=null;activeSource=null;triedSources=new Set();activeTv=null;
  destroyPlayback();
  playerModal.classList.remove('idle');
  setPlayerStatus('Closed');
  setPlayerMessage(null);
}
function closePlayer(){
  stop();
  if(window.parent&&window.parent!==window)window.parent.streamoraHidePlayer?.();
}
$('#closePlayer').onclick=closePlayer;
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){closePlayer();return}
  if(['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName))return;
  if(e.key===' '||e.key.toLowerCase()==='k'){e.preventDefault();togglePlay();wakePlayer()}
  else if(e.key==='ArrowLeft'){videoEl.currentTime=Math.max(0,videoEl.currentTime-10);wakePlayer()}
  else if(e.key==='ArrowRight'){videoEl.currentTime=Math.min(isFinite(videoEl.duration)?videoEl.duration:Infinity,videoEl.currentTime+10);wakePlayer()}
  else if(e.key.toLowerCase()==='m'){$('#btnMute').click()}
  else if(e.key.toLowerCase()==='f')toggleFullscreen();
});

/* Calls from the parent page (same origin, allowed by the sandbox). */
window.streamoraPlayer={startMovie,startTv,startLive,stop};
