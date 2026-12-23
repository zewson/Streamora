const API_PRIMARY='https://db.hls.lol/3',API_FALLBACK='https://api.cinewave.qzz.io/api/tmdb',IMG='https://image.tmdb.org/t/p/';
const state={view:'home',page:1,homePage:1,query:'',genre:'',sort:'popularity.desc',items:[],hero:[],selected:null,loading:false,done:false,liveChannels:null,liveGroups:[],liveError:false,liveUpdatedAt:0};
const $=s=>document.querySelector(s);
const grid=$('#grid');
const sentinel=$('#autoLoad');
const searchInput=$('#search');
const liveSearchInput=$('#liveSearch');
/* Escape text that comes from the movie API before it goes into HTML. */
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
/* Security: block popup tabs and external/phishing links. */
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
function title(x){return x.title||x.name||x.original_title||x.original_name||'Untitled'}
function year(x){return (x.release_date||x.first_air_date||'').slice(0,4)||'—'}
function saved(){try{return JSON.parse(localStorage.getItem('streamora-list')||'[]')}catch{return []}}
function store(a){localStorage.setItem('streamora-list',JSON.stringify(a))}
function poster(x){return x.backdrop_path?IMG+'w780'+x.backdrop_path:(x.poster_path?IMG+'w500'+x.poster_path:'https://placehold.co/780x440/171a23/9ba3b4?text=No+Image')}
function card(x){const id=Number(x.id)||0;return `<article class="movie" data-id="${id}"><div class="poster"><img loading="lazy" decoding="async" src="${esc(poster(x))}" alt="${esc(title(x))}"/><span class="rating">★ ${Number(x.vote_average||0).toFixed(1)}</span><button class="save" data-save="${id}" title="Add to My List">${saved().some(y=>y.id===id)?'✓':'＋'}</button></div><h3>${esc(title(x))}</h3><small>${esc(year(x))} · ${(x.media_type==='tv'||state.view==='tv'?'TV':'Movie')}</small></article>`}
function liveCard(c){const logo=c.logo||'https://placehold.co/320x320/14141f/9ba3b4?text=TV';return `<article class="movie live-card" data-id="${Number(c.id)||0}"><div class="poster live-poster"><img loading="lazy" decoding="async" src="${esc(logo)}" alt="${esc(c.name)}"/><span class="rating live-badge">● LIVE</span></div><h3>${esc(c.name)}</h3><small>${esc(c.group)}</small></article>`}

function onCardClick(e,items,defaultType){
  const save=e.target.closest('[data-save]');
  if(save){
    e.stopPropagation();
    const id=+save.dataset.save,found=items.find(y=>y.id===id);
    if(!found)return;
    const x={...found,media_type:found.media_type||defaultType};
    let a=saved();
    const has=a.some(y=>y.id===id);
    a=has?a.filter(y=>y.id!==id):[...a,x];
    store(a);
    save.textContent=has?'＋':'✓';
    return;
  }
  const c=e.target.closest('.movie');
  if(c){const x=items.find(y=>y.id===+c.dataset.id);if(x){if(x.__live){playLive(x);return}details({...x,media_type:x.media_type||defaultType})}}
}

let loadToken=0;
function filterLive(){
  const q=state.query.toLowerCase();
  return (state.liveChannels||[]).filter(c=>(!state.genre||c.group===state.genre)&&(!q||c.name.toLowerCase().includes(q)||c.group.toLowerCase().includes(q)));
}
/* Live TV channel list from the server (/api/live). Filtered locally by group and search. */
async function loadLive(reset=true){
  const token=++loadToken;
  if(reset){
    state.page=1;state.done=true;state.loading=true;state.liveError=false;state.items=[];
    render();
  }
  try{
    if(!state.liveChannels){
      const r=await fetch('/api/live',{cache:'no-store'});
      const d=await r.json();
      if(!d||!d.ok||!Array.isArray(d.channels))throw Error('bad response');
      state.liveChannels=d.channels.map(c=>({...c,__live:true}));
      state.liveGroups=d.groups||[];
      state.liveUpdatedAt=d.updatedAt||0;
    }
    if(token!==loadToken)return;
    applyGenreOptions();
    state.items=filterLive();
    state.loading=false;
    render();
  }catch(e){
    if(token!==loadToken)return;
    state.loading=false;state.liveError=true;state.items=[];
    render();
  }
}
async function load(reset=true){
  if(state.view==='live')return loadLive(reset);
  const token=++loadToken;
  if(reset){
    state.page=1;state.done=false;state.loading=true;state.items=[];
    grid.innerHTML='<div class="loading">Finding something good…</div>';
    render();
  }
  if(state.view==='watchlist'&&!state.query){
    state.items=saved();state.loading=false;
    render();
    return;
  }
  let path;
  if(state.query)path=`/search/multi?query=${encodeURIComponent(state.query)}&page=${state.page}`;
  else{
    const type=state.view==='tv'?'tv':'movie';
    if(state.view==='anime')path=`/discover/tv?with_genres=16&sort_by=${state.sort}&page=${state.page}`;
    else path=`/discover/${type}?sort_by=${state.sort}&page=${state.page}${state.genre?'&with_genres='+state.genre:''}`;
    if(state.view==='home')path=`/trending/all/week?page=${state.page}`;
  }
  try{
    const d=await api(path);
    if(token!==loadToken)return;
    const defaultType=state.query?'movie':(state.view==='tv'||state.view==='anime'?'tv':'movie');
    const results=(d.results||[]).filter(x=>x.media_type!=='person'&&x.poster_path).map(x=>({...x,media_type:x.media_type||defaultType}));
    if(!results.length||(d.total_pages&&state.page>=d.total_pages))state.done=true;
    state.items=reset?results:[...state.items,...results];
    state.loading=false;
    render();
  }catch(e){
    if(token!==loadToken)return;
    state.loading=false;
    state.done=true;
    if(reset)grid.innerHTML='<div class="loading">Could not load titles. Check your connection and try again.</div>';
    updateSentinel();
  }
}

function updateSentinel(){
  const isHome=state.view==='home'&&!state.query&&!state.genre;
  const canLoad=isHome?state.homePage<5:(state.view!=='watchlist'&&state.view!=='live'&&!state.done);
  sentinel.classList.toggle('hidden',!canLoad);
}

function render(){
  const isHome=state.view==='home'&&!state.query&&!state.genre;
  const isLive=state.view==='live';
  document.body.classList.toggle('browse-view',!isHome);
  $('#hero').style.display=isHome?'flex':'none';
  $('#genre').style.display=['movies','anime','live'].includes(state.view)?'block':'none';
  $('#sort').style.display=isLive?'none':'';
  $('#homeRows').style.display=isHome?'flex':'none';
  $('#liveSearchBar').classList.toggle('hidden',!isLive);
  grid.classList.toggle('live-grid',isLive);
  grid.style.display=isHome?'none':(isLive?'grid':'flex');
  if(!isHome){
    if(state.items.length)grid.innerHTML=state.items.map(isLive?liveCard:card).join('');
    else if(state.loading)grid.innerHTML=`<div class="loading">${isLive?'Loading live channels…':'Finding something good…'}</div>`;
    else if(isLive)grid.innerHTML=`<div class="loading">${state.liveError?'Could not load Live TV channels. Check your connection and try again.':'No live channels found.'}</div>`;
    else grid.innerHTML='<div class="loading">No titles found.</div>';
  }
  $('#pageTitle').textContent=state.query?`Results for “${state.query}”`:state.view==='watchlist'?'Your watchlist':state.view==='tv'?'Popular TV Shows':state.view==='movies'?'Popular Movies':state.view==='anime'?'Anime picks':isLive?'Live TV':'Trending this week';
  updateSentinel();
}

const HOME_ROWS=[['Continue Watching',null],['Trending Movies','/trending/movie/week'],['Trending TV Shows','/trending/tv/week'],['Popular Movies','/movie/popular'],['Top Rated Movies','/movie/top_rated'],['Popular TV Shows','/tv/popular']];
function fillHomeRow(section,items){
  const norm=items.map(x=>({...x,media_type:x.media_type||'movie'}));
  section._items=norm;
  section.querySelector('.row-cards').innerHTML=norm.map(card).join('');
}
function appendHomeRow(name,items){
  const host=$('#homeRows');
  const section=document.createElement('section');
  section.className='home-row';
  section.dataset.row=name;
  section.innerHTML=`<h2>${name}</h2><div class="row-cards"></div>`;
  section.querySelector('.row-cards').addEventListener('click',e=>onCardClick(e,section._items||[],'movie'));
  fillHomeRow(section,items);
  host.appendChild(section);
}

/* quiet=true updates the rows in place (keeps scroll position and loaded rows). */
async function loadHomeRows(quiet){
  const host=$('#homeRows');
  if(!host)return;
  if(!quiet){host.innerHTML='';state.homePage=1}
  for(const [name,path] of HOME_ROWS){
    let items=[];
    if(!path){
      items=saved().slice(0,12).map(x=>({...x,media_type:x.media_type||'movie'}));
    }else{
      try{
        const d=await api(path);
        const type=path.includes('/tv/')?'tv':'movie';
        items=(d.results||[]).filter(x=>x.poster_path).slice(0,18).map(x=>({...x,media_type:x.media_type||type}));
      }catch(e){if(quiet)continue;continue}
    }
    const existing=quiet?host.querySelector(`.home-row[data-row="${name}"]`):null;
    if(!items.length){
      if(existing)existing.remove();
      continue;
    }
    if(existing)fillHomeRow(existing,items);
    else appendHomeRow(name,items);
  }
  updateSentinel();
  if(!quiet)setTimeout(autoLoad,80);
}

let loadingMore=false;
function nearSentinel(){return !sentinel.classList.contains('hidden')&&sentinel.getBoundingClientRect().top<window.innerHeight+500}
async function autoLoad(){
  if(loadingMore||state.loading||!nearSentinel())return;
  const isHome=state.view==='home'&&!state.query&&!state.genre;
  loadingMore=true;
  sentinel.classList.add('loading');
  if(isHome){
    const next=state.homePage+1;
    try{
      const d=await api(`/trending/all/week?page=${next}`);
      const items=(d.results||[]).filter(x=>x.poster_path&&x.media_type!=='person').slice(0,18);
      if(items.length){state.homePage=next;appendHomeRow('More to Explore',items)}
      if(!items.length)state.homePage=5;
    }catch(e){state.homePage=5}
  }else{
    state.page++;
    await load(false);
  }
  loadingMore=false;
  sentinel.classList.remove('loading');
  updateSentinel();
  if(nearSentinel())setTimeout(autoLoad,80);
}
window.addEventListener('scroll',()=>autoLoad(),{passive:true});

/* Realtime search: results update while typing. */
let searchTimer=null;
function applySearch(raw){
  const q=String(raw||'').trim();
  if(q===state.query)return;
  state.query=q;
  state.items=[];
  window.scrollTo({top:0,behavior:'instant'});
  if(state.view==='live'){liveSearchInput.value=q;$('#liveSearchClear').classList.toggle('hidden',!q);load();return}
  document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='home'));
  state.view='home';
  if(q){
    state.genre='';$('#genre').value='';
    load();
  }else{
    state.genre='';$('#genre').value='';
    state.loading=false;state.done=false;
    render();
    loadHomeRows();
  }
}
searchInput.addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>applySearch(searchInput.value),280)});
searchInput.addEventListener('search',()=>{clearTimeout(searchTimer);applySearch(searchInput.value)});
$('#searchForm').onsubmit=e=>{e.preventDefault();clearTimeout(searchTimer);applySearch(searchInput.value)};
/* Live TV: real-time channel search bar above the channel grid. */
let liveSearchTimer=null;
function applyLiveSearch(raw){
  const q=String(raw||'').trim();
  $('#liveSearchClear').classList.toggle('hidden',!q);
  if(q===state.query)return;
  state.query=q;
  searchInput.value=q;
  if(state.view==='live'){state.items=filterLive();render()}
}
liveSearchInput.addEventListener('input',()=>{clearTimeout(liveSearchTimer);liveSearchTimer=setTimeout(()=>applyLiveSearch(liveSearchInput.value),120)});
liveSearchInput.addEventListener('search',()=>{clearTimeout(liveSearchTimer);applyLiveSearch(liveSearchInput.value)});
$('#liveSearchClear').onclick=()=>{liveSearchInput.value='';applyLiveSearch('');liveSearchInput.focus()};
/* Phone: tapping the magnifier with an empty field opens the full-width search bar. */
$('#searchForm').addEventListener('click',e=>{
  if(e.target.closest('button')&&!searchInput.value.trim()&&window.matchMedia('(max-width:650px)').matches){e.preventDefault();searchInput.focus()}
});

let heroIndex=0,heroShow=null;
function renderHeroDots(){
  $('#heroDots').innerHTML=state.hero.map((_,n)=>`<button class="dot ${n===heroIndex?'active':''}" data-dot="${n}"></button>`).join('');
}
async function fetchHero(){
  const d=await api('/trending/all/week');
  const list=(d.results||[]).filter(x=>x.backdrop_path).slice(0,5);
  if(!list.length)return false;
  state.hero=list;
  if(heroIndex>=list.length)heroIndex=0;
  return true;
}
async function heroLoad(){
  try{
    if(!await fetchHero())return;
    heroIndex=0;
    heroShow=function(){
      const x=state.hero[heroIndex];
      $('#hero').style.backgroundImage=`url(${IMG}w1280${x.backdrop_path})`;
      $('#heroTitle').textContent=title(x);
      $('#heroText').textContent=x.overview||'Discover your next favorite story.';
      $('#heroPlay').textContent='▶  Play';
      $('#heroPlay').onclick=()=>details(x);
      $('#heroInfo').onclick=()=>details(x);
    };
    heroShow();
    renderHeroDots();
    $('#heroDots').onclick=e=>{
      if(e.target.dataset.dot){heroIndex=+e.target.dataset.dot;heroShow();renderHeroDots()}
    };
    setInterval(()=>{heroIndex=(heroIndex+1)%state.hero.length;heroShow();renderHeroDots()},5500);
  }catch(e){}
}
/* Refresh the hero and rows from the movie API without a reload. */
async function refreshHero(){
  try{
    if(await fetchHero()&&heroShow){heroShow();renderHeroDots()}
  }catch(e){}
}

let movieGenresHtml='<option value="">All genres</option>';
/* The genre select shows movie genres on movie views and channel groups on Live TV. */
function applyGenreOptions(){
  const sel=$('#genre');
  if(state.view==='live'){
    const groups=state.liveGroups||[];
    const cur=groups.includes(state.genre)?state.genre:'';
    sel.innerHTML='<option value="">All channels</option>'+groups.map(g=>`<option value="${esc(g)}">${esc(g)}</option>`).join('');
    sel.value=cur;state.genre=cur;
  }else{
    sel.innerHTML=movieGenresHtml;
    sel.value=state.genre||'';
  }
}
async function genres(){
  try{
    const d=await api('/genre/movie/list');
    movieGenresHtml='<option value="">All genres</option>'+d.genres.map(g=>`<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('');
    if(state.view!=='live')$('#genre').innerHTML=movieGenresHtml;
  }catch(e){}
}

async function details(x){
  state.selected=x;
  const type=x.media_type||(state.view==='tv'?'tv':'movie');
  try{
    const d=await api(`/${type}/${x.id}`);
    state.selected={...x,...d,media_type:type};
  }catch(e){}
  const m=state.selected;
  $('#detailTitle').textContent=title(m);
  $('#detailType').textContent=(m.media_type||'movie').toUpperCase();
  $('#detailMeta').textContent=`★ ${Number(m.vote_average||0).toFixed(1)}   ·   ${year(m)}   ·   ${(m.genres||[]).slice(0,3).map(g=>g.name).join(' / ')}`;
  $('#detailOverview').textContent=m.overview||'No description available.';
  $('#detailBackdrop').style.backgroundImage=`url(${IMG}w1280${m.backdrop_path||m.poster_path||''})`;
  $('#detail').classList.remove('hidden');
  $('#detailSave').textContent=saved().some(y=>y.id===m.id)?'✓ In My List':'＋ My List';
}

grid.addEventListener('click',e=>onCardClick(e,state.items,state.view==='tv'?'tv':'movie'));

document.querySelectorAll('.nav').forEach(b=>b.onclick=()=>{
  window.scrollTo({top:0,behavior:'instant'});
  document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n===b));
  state.view=b.dataset.view;state.page=1;state.homePage=1;state.items=[];state.query='';state.done=false;state.loading=false;
  searchInput.value='';liveSearchInput.value='';state.genre='';
  applyGenreOptions();
  if(state.view==='home'){render();loadHomeRows()}else load();
});
$('#genre').onchange=()=>{state.genre=$('#genre').value;load()};
$('#sort').onchange=()=>{state.sort=$('#sort').value;load()};

$('#closeDetail').onclick=()=>$('#detail').classList.add('hidden');
$('#detail').onclick=e=>{if(e.target===$('#detail'))$('#detail').classList.add('hidden')};
$('#detailSave').onclick=()=>{
  const x=state.selected;if(!x)return;
  let a=saved();
  const has=a.some(y=>y.id===x.id);
  a=has?a.filter(y=>y.id!==x.id):[...a,x];
  store(a);
  $('#detailSave').textContent=has?'＋ My List':'✓ In My List';
};

/* Own player runs in a sandboxed iframe (player.html). The sandbox has no
   allow-popups and no allow-top-navigation, so no player button can open a
   popup tab or move this page. The parent only opens the overlay and calls
   the player API inside the iframe. */
const playerModal=$('#playerModal'),playerFrame=$('#playerFrame');
let pendingCall=null;
function callPlayer(method,arg){
  const w=playerFrame.contentWindow;
  if(w&&w.streamoraPlayer){try{w.streamoraPlayer[method](arg);return}catch(e){}}
  pendingCall=[method,arg];
}
playerFrame.addEventListener('load',()=>{
  if(!pendingCall)return;
  const [method,arg]=pendingCall;pendingCall=null;
  const w=playerFrame.contentWindow;
  if(w&&w.streamoraPlayer)w.streamoraPlayer[method](arg);
});
function showPlayer(){
  playerModal.classList.remove('hidden');
  document.body.classList.add('player-open');
  try{playerFrame.focus()}catch{}
}
function streamoraHidePlayer(){
  playerModal.classList.add('hidden');
  document.body.classList.remove('player-open');
  try{playerFrame.contentWindow?.streamoraPlayer?.stop?.()}catch{}
}
function streamoraToggleFullscreen(){
  if(document.fullscreenElement)document.exitFullscreen?.();
  else playerModal.requestFullscreen?.().catch(()=>{});
}
function startMoviePlayback(m){showPlayer();callPlayer('startMovie',{id:m.id,title:title(m)})}
function playLive(c){showPlayer();callPlayer('startLive',{id:c.id,name:c.name,url:c.url,group:c.group})}
function startTvPlayback(m){
  showPlayer();
  callPlayer('startTv',{id:m.id,title:title(m),seasons:(m.seasons||[]).filter(s=>s.season_number>0).map(s=>({season_number:s.season_number}))});
}
function closePlayer(){streamoraHidePlayer()}
$('#detailPlay').onclick=()=>{
  const m=state.selected;if(!m)return;
  (m.media_type==='tv'||state.view==='tv')?startTvPlayback(m):startMoviePlayback(m);
};
/* Escape works when focus is on the host page; inside the iframe player.js handles it. */
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!playerModal.classList.contains('hidden'))closePlayer()});
/* Live TV auto-refresh: fetch the channel list again every few minutes so new
   channels appear without a page reload. Only re-renders when the list changed. */
const LIVE_REFRESH_MS=5*60*1000;
async function refreshLive(){
  if(document.hidden)return;
  if(state.view!=='live'||state.loading)return;
  try{
    const r=await fetch('/api/live',{cache:'no-store'});
    const d=await r.json();
    if(!d||!d.ok||!Array.isArray(d.channels))return;
    if(state.view!=='live')return;
    if(state.liveChannels&&state.liveUpdatedAt===d.updatedAt)return;
    state.liveChannels=d.channels.map(c=>({...c,__live:true}));
    state.liveGroups=d.groups||[];
    state.liveUpdatedAt=d.updatedAt||0;
    state.liveError=false;
    applyGenreOptions();
    state.items=filterLive();
    render();
  }catch(e){}
}
setInterval(refreshLive,LIVE_REFRESH_MS);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&state.view==='live')refreshLive()});
window.addEventListener('online',()=>{if(state.view==='live')refreshLive()});

/* Auto-refresh: update hero and home rows regularly so the index stays fresh.
   Runs every 5 minutes while the tab is visible and Home is open, and when
   the tab becomes visible again after being hidden. */
const AUTO_REFRESH_MS=5*60*1000;
let lastHomeRefresh=Date.now();
async function autoRefreshHome(){
  if(document.hidden)return;
  if(state.view!=='home'||state.query||state.genre)return;
  if(!$('#detail').classList.contains('hidden'))return;
  if(!$('#playerModal').classList.contains('hidden'))return;
  if(loadingMore||state.loading)return;
  lastHomeRefresh=Date.now();
  await Promise.all([refreshHero(),loadHomeRows(true)]);
}
setInterval(autoRefreshHome,AUTO_REFRESH_MS);
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&Date.now()-lastHomeRefresh>=AUTO_REFRESH_MS)autoRefreshHome();
});
window.addEventListener('online',()=>{if(Date.now()-lastHomeRefresh>=AUTO_REFRESH_MS)autoRefreshHome()});

/* Boot */
render();
heroLoad();
genres();
loadHomeRows();
window.addEventListener('scroll',()=>document.querySelector('.headers')?.classList.toggle('scrolled',window.scrollY>10),{passive:true});
