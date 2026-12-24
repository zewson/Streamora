/* Streamora player. Runs inside a sandboxed iframe (player.html).
   Live TV plays in the own <video> element through the Worker proxy.
   Movies and TV episodes play in an embedded provider player (same resolver
   as the Streamora starter app), because the provider CDNs block Cloudflare
   Worker requests. */
'use strict';
const API_PRIMARY='https://db.hls.lol/3',API_FALLBACK='https://api.cinewave.qzz.io/api/tmdb';
const STREAM_API='https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main/';
const EXTRA_SERVERS=['orion','bigbang','kisskh'];
const $=s=>document.querySelector(s);
const playerModal=$('#playerModal'),videoEl=$('#ownVideo'),playerMsg=$('#playerMessage'),seekBar=$('#seekBar');
const stage=$('.nf-stage'),bottomBar=$('.nf-bottom');
let hls=null,idleTimer=null,playCtx=null,activeSource=null,playToken=0,seeking=false,embedFrame=null,activeTv=null;
let episodeRuntimes={},autoNextTimer=null,autoNextArmed=false,autoNextEnabled=true,subTrack=null,subUrl=null;
const autoNextBox=$('#autoNext');
try{autoNextEnabled=localStorage.getItem('streamora-autonext')!=='0'}catch{}
autoNextBox.checked=autoNextEnabled;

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

/* --- Provider resolver (same logic as the Streamora starter app) --- */
function safeEmbed(url){try{const u=new URL(url);if(!['https:','http:'].includes(u.protocol))throw Error('Invalid protocol');return u.href}catch{return null}}
async function readText(url){const r=await fetch(url,{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return (await r.text()).trim()}
async function readJson(url){const r=await fetch(url,{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return r.json()}
async function hasExtraStream(type,id,season,episode){
  const checks=EXTRA_SERVERS.map(async srv=>{
    try{
      let key;
      if(type==='movie')key=await readText(`${STREAM_API}${srv}/movie/${id}`);
      else{const d=await readJson(`${STREAM_API}${srv}/tv/${id}/S${season}.json?t=${Date.now()}`);key=String(d?.[episode]||'').trim()}
      return key&&!key.includes('#')&&/^https?:/i.test(key)?srv:null;
    }catch{return null}
  });
  const results=await Promise.all(checks);
  return results.find(Boolean)||null;
}
/* One title can have several embed sources. We keep them in order and use the
   first one that reacts, so a dead source no longer stops playback. */
function addCandidate(list,label,url){
  const u=safeEmbed(url);
  if(!u||list.some(c=>c.url===u))return;
  list.push({label,url:u});
}
async function resolveMovieCandidates(id){
  const list=[];
  try{
    const key=await readText(`${STREAM_API}hls/movie/${id}`);
    if(key){
      if(/\.(mp4|m3u8)(\?|$)|modiplay|\/play\/|\/hls3\//i.test(key))addCandidate(list,'HLS index',`https://vidout.pages.dev/movie/${id}`);
      else if(/^https?:\/\//i.test(key)&&!key.toLowerCase().endsWith('.txt'))addCandidate(list,'HLS index',key);
      else if(!key.includes('.')&&!/^https?:/i.test(key))addCandidate(list,'HLS index',`https://watchouteng.rpmvid.com/#${encodeURIComponent(key)}&api=all`);
    }
  }catch(e){console.info('Primary movie index unavailable',e)}
  try{const extra=await hasExtraStream('movie',id);if(extra)addCandidate(list,`${extra} server`,`https://vidout.pages.dev/movie/${id}`)}catch{}
  addCandidate(list,'Orion',`https://vidout.pages.dev/movie/${id}`);
  addCandidate(list,'Vidrift',`https://embed.vidrift.net/embed/movie/${id}?exit=1`);
  return list;
}
async function resolveEpisodeCandidates(id,season,episode){
  const list=[];
  try{
    const d=await readJson(`${STREAM_API}hls/tv/${id}/S${season}.json?t=${Date.now()}`);
    const key=String(d?.[episode]||'').trim();
    if(key){
      if(key.toLowerCase().includes('kisskh.megaplay'))addCandidate(list,'KissKH',key.split('?')[0]+'?color=E50914&autoplay=true');
      else if(/\.(mp4|m3u8)(\?|$)|\/hls3?\/|\/play/i.test(key)&&!key.toLowerCase().includes('bigf.imostatic'))addCandidate(list,'HLS index',`https://vidout.pages.dev/tv/${id}/S${season}/E${episode}`);
      else if(/^https?:\/\//i.test(key)&&!key.toLowerCase().includes('bigf.imostatic'))addCandidate(list,'HLS index',key);
      else if(!key.includes('.')&&!/^https?:/i.test(key))addCandidate(list,'HLS index',`https://watchouteng.rpmvid.com/#${encodeURIComponent(key)}&api=all`);
    }
  }catch(e){console.info('Primary episode index unavailable',e)}
  const extra=await hasExtraStream('tv',id,season,episode);
  if(extra)addCandidate(list,`${extra} server`,`https://vidout.pages.dev/tv/${id}/S${season}/E${episode}`);
  addCandidate(list,'Orion',`https://vidout.pages.dev/tv/${id}/S${season}/E${episode}`);
  addCandidate(list,'Vidrift',`https://embed.vidrift.net/embed/tv/${id}/${season}/${episode}?exit=1`);
  return list;
}

/* --- Embedded player (movies and TV episodes) --- */
let candidates=[],candidateIdx=0,embedLoadTimer=null;
function updateTryNextLabel(){
  const b=$('#tryNextSource');
  b.textContent=candidates.length>1?`Try next source (${candidateIdx+1}/${candidates.length})`:'Reload source';
  b.classList.remove('hidden');
  const sel=$('#sourceSelect');
  if(sel){
    if(candidates.length>1){
      sel.innerHTML=candidates.map((c,i)=>`<option value="${i}">${String(c.label||'Source').replace(/[&<>"']/g,'')} ${i+1}/${candidates.length}</option>`).join('');
      sel.value=String(candidateIdx);
      sel.classList.remove('hidden');
    }else{sel.classList.add('hidden');sel.innerHTML=''}
  }
}
/* Quick reachability check. It runs in no-cors mode, so only a network failure
   or a timeout counts as unhealthy; the real test is the iframe load. */
function candidateHealthy(c){
  return new Promise(resolve=>{
    const ctrl=typeof AbortController!=='undefined'?new AbortController():null;
    let done=false;
    const finish=ok=>{if(done)return;done=true;clearTimeout(timer);resolve(ok)};
    const timer=setTimeout(()=>{try{ctrl&&ctrl.abort()}catch{};finish(false)},5000);
    fetch(c.url,{method:'GET',mode:'no-cors',cache:'no-store',redirect:'follow',signal:ctrl?ctrl.signal:undefined})
      .then(()=>{try{ctrl&&ctrl.abort()}catch{};finish(true)})
      .catch(()=>finish(false));
  });
}
function mountEmbed(url,label){
  const src=safeEmbed(url);
  if(!src){
    setPlayerMessage('The source returned an invalid playback address.');
    setPlayerStatus('Could not load source');
    return;
  }
  destroyPlayback();
  videoEl.style.display='none';
  bottomBar.style.display='none';
  if(!embedFrame){
    embedFrame=document.createElement('iframe');
    embedFrame.className='own-video';
    embedFrame.title='Video player';
    embedFrame.setAttribute('allow','autoplay; fullscreen; encrypted-media; picture-in-picture');
    embedFrame.allowFullscreen=true;
    embedFrame.referrerPolicy='strict-origin-when-cross-origin';
    embedFrame.style.border='0';
    embedFrame.addEventListener('load',()=>{
      if(embedFrame.src==='about:blank')return;
      clearTimeout(embedLoadTimer);
      setPlayerMessage(null);
      if(playCtx&&playCtx.kind==='tv')scheduleAutoNext();
      setPlayerStatus(`Player loaded from ${label||'the source'}.${autoNextSuffix()}`);
    });
    embedFrame.addEventListener('error',()=>{
      if(playCtx&&playCtx.kind!=='live')nextCandidate('Player frame failed to load.');
    });
    stage.insertBefore(embedFrame,videoEl);
  }
  embedFrame.style.display='block';
  setPlayerMessage('Loading player…');
  setPlayerStatus(`Opening ${label||'the source'} player…`);
  embedFrame.src=src;
  updateTryNextLabel();
  wakePlayer();
}
async function startEmbed(){
  if(!playCtx)return;
  const token=++playToken;
  clearTimeout(embedLoadTimer);
  candidates=[];candidateIdx=0;
  setPlayerMessage('Finding a playable source…');
  setPlayerStatus('Checking configured sources…');
  $('#tryNextSource').classList.add('hidden');
  let list=[];
  try{
    list=playCtx.kind==='movie'
      ?await resolveMovieCandidates(playCtx.id)
      :await resolveEpisodeCandidates(playCtx.id,playCtx.season,playCtx.episode);
  }catch(e){list=[]}
  if(token!==playToken)return;
  if(!list.length){
    setPlayerMessage('No playable source was found for this title. Please try again later.');
    setPlayerStatus('All configured sources failed');
    return;
  }
  setPlayerStatus(`Checking ${list.length} source${list.length>1?'s':''}…`);
  const health=await Promise.all(list.map(candidateHealthy));
  if(token!==playToken)return;
  const good=list.filter((_,i)=>health[i]),bad=list.filter((_,i)=>!health[i]);
  if(bad.length)console.info('Unreachable sources skipped:',bad.map(c=>c.label).join(', '));
  /* Healthy sources first, then the rest as a last resort. */
  candidates=[...good,...bad];
  candidateIdx=0;
  mountCandidate(token);
}
function mountCandidate(token){
  if(token!==playToken||!playCtx)return;
  const c=candidates[candidateIdx];
  if(!c){
    setPlayerMessage('No playable source was found for this title. Please try again later.');
    setPlayerStatus('All configured sources failed');
    return;
  }
  const label=c.label||'source';
  mountEmbed(c.url,label);
  updateTryNextLabel();
  clearTimeout(embedLoadTimer);
  embedLoadTimer=setTimeout(()=>{
    if(token!==playToken||!playCtx||playCtx.kind==='live')return;
    if(!embedFrame||embedFrame.src==='about:blank')return;
    if(candidates.length>1)nextCandidate(`Source "${label}" took too long.`);
    else setPlayerStatus(`${label} is taking a long time to load.`);
  },18000);
}
/* Switch to the next source in the list. Dead sources are skipped this way too. */
function nextCandidate(reason){
  if(!playCtx||playCtx.kind==='live')return;
  if(candidates.length<2){startEmbed();return}
  if(reason)console.info(reason);
  candidateIdx=(candidateIdx+1)%candidates.length;
  clearTimeout(embedLoadTimer);
  setPlayerMessage(null);
  mountCandidate(playToken);
}
/* Auto next: the embed player cannot report its end, so we use the TMDB
   episode runtime as a timer. It starts when the player frame loads. */
function clearAutoNext(){
  clearTimeout(autoNextTimer);
  autoNextTimer=null;
  autoNextArmed=false;
}
function autoNextInfo(){
  if(!autoNextEnabled||!playCtx||playCtx.kind!=='tv')return null;
  const runtime=Number(episodeRuntimes[playCtx.episode])||0;
  if(!runtime)return null;
  const current=Number(playCtx.episode);
  const hasNext=[...$('#episodeSelect').options].some(o=>Number(o.value)===current+1);
  return hasNext?runtime:null;
}
function autoNextSuffix(){
  const runtime=autoNextInfo();
  return runtime?` Auto next after about ${runtime} min.`:'';
}
function scheduleAutoNext(){
  if(autoNextArmed)return;
  const runtime=autoNextInfo();
  if(!runtime)return;
  autoNextArmed=true;
  autoNextTimer=setTimeout(()=>{
    if(!playCtx||playCtx.kind!=='tv'||!autoNextEnabled)return;
    autoNextArmed=false;
    if(!stepEpisode(1))setPlayerStatus('Last episode of this season.');
  },runtime*60000+5000);
}
autoNextBox.addEventListener('change',()=>{
  autoNextEnabled=autoNextBox.checked;
  try{localStorage.setItem('streamora-autonext',autoNextEnabled?'1':'0')}catch{}
  if(!autoNextEnabled){
    clearAutoNext();
    setPlayerStatus('Auto next is off.');
    return;
  }
  if(playCtx&&playCtx.kind==='tv'&&embedFrame&&embedFrame.src&&embedFrame.src!=='about:blank'&&!autoNextArmed)scheduleAutoNext();
});

/* --- Own video playback (Live TV) --- */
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
  }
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
async function startLive(ch){
  activeTv=null;
  if(embedFrame){embedFrame.src='about:blank';embedFrame.style.display='none'}
  videoEl.style.display='';
  bottomBar.style.display='';
  playCtx={kind:'live'};
  ++playToken;
  clearTimeout(idleTimer);
  clearAutoNext();
  $('#playerHeading').textContent=ch.name||'Live TV';
  $('#episodeControls').classList.add('hidden');
  $('#tryNextSource').classList.add('hidden');
  $('#sourceSelect').classList.add('hidden');
  $('#btnSubs').classList.remove('hidden');
  wakePlayer();
  destroyPlayback();
  mountSource({key:'live',live:true,label:ch.name||'Live TV',url:ch.url,hls:true});
}
async function startMovie(m){
  activeTv=null;
  playCtx={kind:'movie',id:m.id};
  $('#playerHeading').textContent=m.title||'Now playing';
  $('#episodeControls').classList.add('hidden');
  await startEmbed();
}

/* --- Own controls --- */
function updatePlayBtn(){$('#btnPlay').textContent=videoEl.paused?'▶':'❚❚'}
function togglePlay(){
  if(!videoEl.src)return;
  if(videoEl.paused)videoEl.play().catch(()=>{});else videoEl.pause();
}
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
async function fillSeasonEpisodes(seasonNumber){
  if(!activeTv)return;
  const select=$('#episodeSelect');
  select.innerHTML='<option>Loading…</option>';
  try{
    const d=await api(`/tv/${activeTv.id}/season/${seasonNumber}`);
    const eps=d.episodes||[];
    episodeRuntimes={};
    eps.forEach(ep=>{const n=Number(ep.episode_number);if(n>0)episodeRuntimes[n]=Number(ep.runtime)||0});
    select.innerHTML=eps.map(ep=>`<option value="${String(ep.episode_number).replace(/[^0-9]/g,'')}">E${String(ep.episode_number).replace(/[^0-9]/g,'')} · ${String(ep.name||'Episode').replace(/[&<>"']/g,'')}</option>`).join('')||'<option value="1">Episode 1</option>';
  }catch{episodeRuntimes={};select.innerHTML='<option value="1">Episode 1</option>'}
}
async function startEpisodePlayback(){
  if(!activeTv)return;
  const s=Number($('#seasonSelect').value||1),e=Number($('#episodeSelect').value||1);
  clearAutoNext();
  playCtx={kind:'tv',id:activeTv.id,season:s,episode:e};
  $('#playerHeading').textContent=`${activeTv.title||'Now playing'} · S${s} E${e}`;
  $('#tryNextSource').classList.add('hidden');
  try{window.parent.postMessage({type:'streamora-progress',id:activeTv.id,season:s,episode:e},'*')}catch{}
  wakePlayer();
  await startEmbed();
}
async function startTv(m){
  activeTv=m;
  $('#playerHeading').textContent=m.title||'Now playing';
  $('#episodeControls').classList.remove('hidden');
  const seasons=m.seasons||[];
  $('#seasonSelect').innerHTML=seasons.map(s=>`<option value="${Number(s.season_number)}">Season ${Number(s.season_number)}</option>`).join('')||'<option value="1">Season 1</option>';
  const first=Number($('#seasonSelect').value||1);
  await fillSeasonEpisodes(first);
  /* Resume from the last watched season and episode when possible. */
  if(Number(m.season)>0){
    $('#seasonSelect').value=String(Number(m.season));
    await fillSeasonEpisodes(Number(m.season));
    if(Number(m.episode)>0&&[...$('#episodeSelect').options].some(o=>Number(o.value)===Number(m.episode))){
      $('#episodeSelect').value=String(Number(m.episode));
    }
  }
  await startEpisodePlayback();
}
$('#seasonSelect').onchange=()=>fillSeasonEpisodes(Number($('#seasonSelect').value));
$('#playEpisodeBtn').onclick=startEpisodePlayback;
/* Prev / Next episode: move through the episode list without extra steps. */
function stepEpisode(dir){
  if(!activeTv)return;
  const sel=$('#episodeSelect');
  const opts=[...sel.options].map(o=>Number(o.value)).filter(n=>n>0);
  if(!opts.length)return;
  const cur=Number(sel.value)||opts[0];
  const idx=opts.indexOf(cur);
  const next=opts[Math.min(opts.length-1,Math.max(0,idx+dir))];
  if(next===cur)return false;
  sel.value=String(next);
  wakePlayer();
  startEpisodePlayback();
  return true;
}
$('#prevEpisodeBtn').onclick=()=>stepEpisode(-1);
$('#nextEpisodeBtn').onclick=()=>stepEpisode(1);
/* Server / source switch inside the player. */
$('#sourceSelect').onchange=e=>{
  if(!playCtx||playCtx.kind==='live'||!candidates.length)return;
  candidateIdx=Math.max(0,Math.min(candidates.length-1,Number(e.target.value)||0));
  clearTimeout(embedLoadTimer);
  setPlayerMessage(null);
  mountCandidate(playToken);
};
$('#tryNextSource').onclick=()=>nextCandidate();

/* --- Subtitles for the own <video> player (Live TV) ---
   The embed players run on other domains and do not share their play time,
   so subtitles cannot be synced there. Here the user can load a local .srt
   or .vtt file and the browser syncs it to the video. */
const subFileInput=$('#subFile'),btnSubs=$('#btnSubs');
function removeSubtitles(){
  if(subTrack){try{subTrack.remove()}catch{}subTrack=null}
  if(subUrl){try{URL.revokeObjectURL(subUrl)}catch{}subUrl=null}
  if(btnSubs){
    btnSubs.classList.remove('sub-on');
    btnSubs.setAttribute('aria-pressed','false');
    btnSubs.title='Load a subtitle file (.srt or .vtt)';
  }
  try{subFileInput.value=''}catch{}
}
function toVtt(text){
  const t=text.replace(/^\uFEFF/,'').replace(/\r/g,'').replace(/(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/g,'$1:$2:$3.$4');
  return /^WEBVTT/i.test(t)?t:'WEBVTT\n\n'+t;
}
btnSubs.onclick=()=>{
  if(!subTrack){subFileInput.click();return}
  const showing=subTrack.track&&subTrack.track.mode==='showing';
  if(subTrack.track)subTrack.track.mode=showing?'hidden':'showing';
  btnSubs.classList.toggle('sub-on',!showing);
  btnSubs.setAttribute('aria-pressed',showing?'false':'true');
  setPlayerStatus(!showing?'Subtitles on.':'Subtitles off.');
};
subFileInput.onchange=()=>{
  const f=subFileInput.files&&subFileInput.files[0];
  if(!f)return;
  const reader=new FileReader();
  reader.onload=()=>{
    try{
      const text=toVtt(String(reader.result||''));
      if(!/^WEBVTT/i.test(text)||text.length<10)throw Error('bad file');
      if(subTrack){try{subTrack.remove()}catch{}subTrack=null}
      if(subUrl){try{URL.revokeObjectURL(subUrl)}catch{}subUrl=null}
      subUrl=URL.createObjectURL(new Blob([text],{type:'text/vtt'}));
      subTrack=document.createElement('track');
      subTrack.kind='subtitles';subTrack.label='Subtitles';subTrack.srclang='en';subTrack.src=subUrl;subTrack.default=true;
      videoEl.appendChild(subTrack);
      try{subTrack.track.mode='showing'}catch{}
      btnSubs.classList.add('sub-on');
      btnSubs.setAttribute('aria-pressed','true');
      btnSubs.title='Subtitles on (click to turn off)';
      setPlayerStatus('Subtitles loaded from your file.');
    }catch(e){
      setPlayerStatus('Could not read that subtitle file. Use a .srt or .vtt file.');
      removeSubtitles();
    }
  };
  reader.onerror=()=>setPlayerStatus('Could not read that subtitle file.');
  reader.readAsText(f);
};

/* --- Stop / close --- */
function stop(){
  playToken++;
  clearTimeout(idleTimer);
  clearTimeout(embedLoadTimer);
  clearAutoNext();
  episodeRuntimes={};
  candidates=[];candidateIdx=0;
  $('#sourceSelect').classList.add('hidden');
  $('#sourceSelect').innerHTML='';
  removeSubtitles();
  btnSubs.classList.add('hidden');
  playCtx=null;activeSource=null;activeTv=null;
  destroyPlayback();
  if(embedFrame){embedFrame.src='about:blank';embedFrame.style.display='none'}
  videoEl.style.display='';
  bottomBar.style.display='';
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
  if(playCtx&&playCtx.kind!=='live')return;
  if(e.key===' '||e.key.toLowerCase()==='k'){e.preventDefault();togglePlay();wakePlayer()}
  else if(e.key==='ArrowLeft'){videoEl.currentTime=Math.max(0,videoEl.currentTime-10);wakePlayer()}
  else if(e.key==='ArrowRight'){videoEl.currentTime=Math.min(isFinite(videoEl.duration)?videoEl.duration:Infinity,videoEl.currentTime+10);wakePlayer()}
  else if(e.key.toLowerCase()==='m'){$('#btnMute').click()}
  else if(e.key.toLowerCase()==='f')toggleFullscreen();
});

window.streamoraPlayer={startMovie,startTv,startLive,stop};
