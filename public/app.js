const API_PRIMARY='https://db.hls.lol/3',API_FALLBACK='https://api.cinewave.qzz.io/api/tmdb',IMG='https://image.tmdb.org/t/p/';
const state={view:'home',page:1,homePage:1,query:'',genre:'',sort:'popularity.desc',items:[],hero:[],selected:null,loading:false,done:false,liveChannels:null,liveGroups:[],liveError:false,liveUpdatedAt:0,totalPages:0,cycleSeen:new Set(),homeSeen:new Set(),homeDiscover:false,discoverPage:0,discoverSort:0,homeDay:'',rowName:'',rowPath:'',rowType:'movie'};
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
  if(href.startsWith('#')||a.closest('#brandPage'))return;
  let u=null;try{u=new URL(href,location.href)}catch{}
  if(!u||u.origin!==location.origin){e.preventDefault();e.stopPropagation()}
},true);

/* API response cache: 10 minutes in memory, plus sessionStorage for reloads.
   It also gives a stale copy when the network is down. */
const API_TTL=10*60*1000,API_STORE='streamora-api:';
const apiCache=new Map();
function cacheRead(path){
  const now=Date.now();
  let hit=apiCache.get(path);
  if(!hit){
    try{const raw=sessionStorage.getItem(API_STORE+path);if(raw)hit=JSON.parse(raw)}catch(e){}
    if(hit&&hit.v)apiCache.set(path,hit);
  }
  return hit&&now-hit.t<API_TTL?hit.v:null;
}
function cacheWrite(path,v){
  const hit={t:Date.now(),v};
  apiCache.set(path,hit);
  if(apiCache.size>150)apiCache.delete(apiCache.keys().next().value);
  try{const raw=JSON.stringify(hit);if(raw.length<200000)sessionStorage.setItem(API_STORE+path,raw)}catch(e){}
}
async function api(path){
  const cached=cacheRead(path);
  if(cached)return cached;
  let data=null;
  try{const r=await fetch(API_PRIMARY+path);if(r.status!==429&&r.ok)data=await r.json()}catch(e){}
  if(!data){
    const i=path.indexOf('?'),p=i<0?path:path.slice(0,i),q=i<0?'':path.slice(i);
    const r=await fetch(`${API_FALLBACK}?path=${encodeURIComponent(p)}&query=${encodeURIComponent(q)}`);
    if(!r.ok)throw Error('API unavailable');
    data=await r.json();
  }
  cacheWrite(path,data);
  return data;
}
function title(x){return x.title||x.name||x.original_title||x.original_name||'Untitled'}
function year(x){return (x.release_date||x.first_air_date||'').slice(0,4)||'—'}
function saved(){try{return JSON.parse(localStorage.getItem('streamora-list')||'[]')}catch{return []}}
function store(a){localStorage.setItem('streamora-list',JSON.stringify(a))}
/* Interest profile: counts genre ids from opened, played and saved titles. */
const INTEREST_KEY='streamora-interest',DAY_KEY='streamora-home-day';
function todayKey(){const d=new Date();return `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`}
function loadInterest(){try{return JSON.parse(localStorage.getItem(INTEREST_KEY)||'{}')||{}}catch{return {}}}
function saveInterest(o){try{localStorage.setItem(INTEREST_KEY,JSON.stringify(o))}catch{}}
function itemGenreIds(x){return Array.isArray(x?.genres)?x.genres.map(g=>Number(g.id)).filter(Boolean):(Array.isArray(x?.genre_ids)?x.genre_ids.map(Number).filter(Boolean):[])}
function addInterest(x,weight=1){
  const ids=itemGenreIds(x);
  if(!ids.length)return;
  const o=loadInterest();
  ids.forEach(id=>{o[id]=(Number(o[id])||0)+weight});
  saveInterest(o);
}
function topGenres(n=3){
  return Object.entries(loadInterest()).sort((a,b)=>b[1]-a[1]).slice(0,n).map(e=>Number(e[0])).filter(Boolean);
}
/* Continue Watching: last played titles and the last episode, newest first. */
const PROGRESS_KEY='streamora-progress';
function progressList(){try{const a=JSON.parse(localStorage.getItem(PROGRESS_KEY)||'[]');return Array.isArray(a)?a:[]}catch{return[]}}
function progressFor(x){
  const type=x?.media_type||'movie';
  return progressList().find(y=>Number(y.id)===Number(x?.id)&&(y.media_type||'movie')===type)||null;
}
function saveProgress(x,extra){
  if(!x||!x.id)return;
  const type=x.media_type||'movie';
  const old=progressFor({...x,media_type:type})||{};
  const item={
    id:x.id,media_type:type,title:x.title||x.name||old.title||'Untitled',
    poster_path:x.poster_path||old.poster_path||'',backdrop_path:x.backdrop_path||old.backdrop_path||'',
    release_date:x.release_date||old.release_date||'',first_air_date:x.first_air_date||old.first_air_date||'',
    vote_average:x.vote_average??old.vote_average??0,
    season:Number(extra?.season)||old.season,episode:Number(extra?.episode)||old.episode,ts:Date.now()
  };
  const a=progressList().filter(y=>!(Number(y.id)===Number(item.id)&&(y.media_type||'movie')===type));
  a.unshift(item);
  try{localStorage.setItem(PROGRESS_KEY,JSON.stringify(a.slice(0,12)))}catch{}
}
function poster(x){return x.backdrop_path?IMG+'w780'+x.backdrop_path:(x.poster_path?IMG+'w500'+x.poster_path:'https://placehold.co/780x440/171a23/9ba3b4?text=No+Image')}
/* Responsive image attributes: small screens download a smaller poster. */
function posterAttrs(x){
  if(x.backdrop_path)return `src="${esc(IMG+'w780'+x.backdrop_path)}" srcset="${esc(IMG+'w300'+x.backdrop_path)} 300w, ${esc(IMG+'w780'+x.backdrop_path)} 780w" sizes="(max-width:650px) 44vw, 240px"`;
  if(x.poster_path)return `src="${esc(IMG+'w500'+x.poster_path)}" srcset="${esc(IMG+'w342'+x.poster_path)} 342w, ${esc(IMG+'w500'+x.poster_path)} 500w" sizes="(max-width:650px) 44vw, 240px"`;
  return `src="${esc(poster(x))}"`;
}
function card(x){
  const id=Number(x.id)||0;
  const isTv=x.media_type==='tv'||state.view==='tv';
  const resume=x.__resume&&isTv&&x.season?` · Resume S${x.season}${x.episode?' E'+x.episode:''}`:'';
  return `<article class="movie" data-id="${id}"><div class="poster"><img loading="lazy" decoding="async" ${posterAttrs(x)} alt="${esc(title(x))}"/><span class="rating">★ ${Number(x.vote_average||0).toFixed(1)}</span><button class="save" data-save="${id}" title="Add to My List">${saved().some(y=>y.id===id)?'✓':'＋'}</button></div><h3>${esc(title(x))}</h3><small>${esc(year(x))} · ${isTv?'TV':'Movie'}${esc(resume)}</small></article>`;
}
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
    if(!has)addInterest(x,2);
    a=has?a.filter(y=>y.id!==id):[...a,x];
    store(a);
    save.textContent=has?'＋':'✓';
    return;
  }
  const c=e.target.closest('.movie');
  if(c){const x=items.find(y=>y.id===+c.dataset.id);if(x){if(x.__live){playLive(x);return}addInterest(x);details({...x,media_type:x.media_type||defaultType})}}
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
    state.page=1;state.done=false;state.loading=true;state.items=[];state.totalPages=0;state.cycleSeen=new Set();
    grid.innerHTML='<div class="loading">Finding something good…</div>';
    render();
  }
  /* Endless scroll for browse views: start again from page 1 after the last page. */
  if(!reset&&!state.query&&state.totalPages&&state.page>state.totalPages){state.page=1;state.cycleSeen=new Set();}
  if(state.view==='watchlist'&&!state.query){
    state.items=saved();state.loading=false;
    render();
    return;
  }
  let path;
  if(state.view==='row'){
    path=`${state.rowPath}${state.rowPath.includes('?')?'&':'?'}page=${state.page}`;
  }else if(state.query)path=`/search/multi?query=${encodeURIComponent(state.query)}&page=${state.page}`;
  else{
    const type=state.view==='tv'?'tv':'movie';
    if(state.view==='anime')path=`/discover/tv?with_genres=16&sort_by=${state.sort}&page=${state.page}`;
    else path=`/discover/${type}?sort_by=${state.sort}&page=${state.page}${state.genre?'&with_genres='+state.genre:''}`;
    if(state.view==='home')path=`/trending/all/week?page=${state.page}`;
  }
  try{
    const d=await api(path);
    if(token!==loadToken)return;
    const defaultType=state.query?'movie':(state.view==='tv'||state.view==='anime'?'tv':(state.view==='row'?state.rowType:'movie'));
    let results=(d.results||[]).filter(x=>x.media_type!=='person'&&x.poster_path).map(x=>({...x,media_type:x.media_type||defaultType}));
    if(d.total_pages)state.totalPages=d.total_pages;
    if(state.query){
      /* Search results are finite: stop at the last page. */
      if(!results.length||(d.total_pages&&state.page>=d.total_pages))state.done=true;
    }else{
      /* Browse views stay endless and avoid repeats while a cycle runs. */
      const key=x=>(x.media_type||'')+':'+x.id;
      results=results.filter(x=>!state.cycleSeen.has(key(x)));
      results.forEach(x=>state.cycleSeen.add(key(x)));
      if(!results.length)state.done=true;
    }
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
  const canLoad=isHome?true:(state.view!=='watchlist'&&state.view!=='live'&&!state.done);
  sentinel.classList.toggle('hidden',!canLoad);
}

function render(){
  const isHome=state.view==='home'&&!state.query&&!state.genre;
  const isLive=state.view==='live';
  document.body.classList.toggle('browse-view',!isHome);
  $('#hero').style.display=isHome?'flex':'none';
  $('#genre').style.display=['movies','anime','live'].includes(state.view)?'block':'none';
  $('#sort').style.display=(isLive||state.view==='row')?'none':'';
  $('#homeRows').style.display=isHome?'flex':'none';
  $('#liveSearchBar').classList.toggle('hidden',!isLive);
  grid.classList.toggle('live-grid',isLive);
  grid.style.display=isHome?'none':'grid';
  if(!isHome){
    if(state.items.length)grid.innerHTML=state.items.map(isLive?liveCard:card).join('');
    else if(state.loading)grid.innerHTML=`<div class="loading">${isLive?'Loading live channels…':'Finding something good…'}</div>`;
    else if(isLive)grid.innerHTML=`<div class="loading">${state.liveError?'Could not load Live TV channels. Check your connection and try again.':'No live channels found.'}</div>`;
    else grid.innerHTML='<div class="loading">No titles found.</div>';
  }
  $('#pageTitle').textContent=state.query?`Results for “${state.query}”`:state.view==='watchlist'?'Your watchlist':state.view==='row'?state.rowName:state.view==='tv'?'Popular TV Shows':state.view==='movies'?'Popular Movies':state.view==='anime'?'Anime picks':isLive?'Live TV':'Trending today';
  updateSentinel();
}

const HOME_ROWS=[['For You',null],['Trending Today','/trending/all/day'],['Trending Movies','/trending/movie/day'],['Trending TV Shows','/trending/tv/day'],['Popular Movies','/movie/popular'],['Top Rated Movies','/movie/top_rated'],['Popular TV Shows','/tv/popular'],['Bengali Movies','/discover/movie?with_original_language=bn&with_origin_country=IN&sort_by=primary_release_date.desc']];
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
  const canSeeAll=HOME_ROWS.some(r=>r[0]===name&&r[1]);
  section.innerHTML=`<div class="row-head"><h2>${name}</h2>${canSeeAll?`<button class="row-more" type="button" data-row-more="${name}">See all →</button>`:''}</div><div class="row-cards"></div>`;
  const more=section.querySelector('.row-more');
  if(more)more.onclick=()=>openRow(name);
  section.querySelector('.row-cards').addEventListener('click',e=>onCardClick(e,section._items||[],'movie'));
  fillHomeRow(section,items);
  host.appendChild(section);
}
/* "See all": open one home row as a full endless grid. */
function openRow(name){
  const entry=HOME_ROWS.find(r=>r[0]===name&&r[1]);
  if(!entry)return;
  window.scrollTo({top:0,behavior:'instant'});
  document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='home'));
  state.view='row';state.rowName=name;state.rowPath=entry[1];state.rowType=rowDefaultType(entry[1]);
  state.query='';state.genre='';state.page=1;state.done=false;state.loading=false;
  searchInput.value='';liveSearchInput.value='';
  applyGenreOptions();
  load();
}
/* For You: titles from the genres the user opens, plays and saves. */
async function fetchForYou(limit=18){
  const savedItems=saved().slice().reverse().map(x=>({...x,media_type:x.media_type||'movie'}));
  const g=topGenres(3);
  let picks=[];
  if(g.length){
    const queries=[['movie',`/discover/movie?with_genres=${g.join('|')}&sort_by=popularity.desc&page=1`],['tv',`/discover/tv?with_genres=${g.join('|')}&sort_by=popularity.desc&page=1`]];
    const parts=await Promise.all(queries.map(async ([type,path])=>{
      try{
        const d=await api(path);
        return (d.results||[]).filter(x=>x.poster_path).map(x=>({...x,media_type:x.media_type||type}));
      }catch(e){return []}
    }));
    const max=Math.max(parts[0].length,parts[1].length);
    for(let i=0;i<max&&picks.length<limit;i++){
      if(parts[0][i])picks.push(parts[0][i]);
      if(parts[1][i]&&picks.length<limit)picks.push(parts[1][i]);
    }
  }
  const seen=new Set();
  const merged=[];
  /* Saved titles come first, then the interest picks. */
  for(const x of [...savedItems,...picks]){
    const k=(x.media_type||'movie')+':'+x.id;
    if(seen.has(k))continue;
    seen.add(k);merged.push(x);
    if(merged.length>=limit)break;
  }
  return merged;
}
function rowDefaultType(path){return path&&path.includes('/tv/')?'tv':'movie'}
/* quiet=true updates the rows in place (keeps scroll position and loaded rows). */
async function loadHomeRows(quiet){
  const host=$('#homeRows');
  if(!host)return;
  const day=todayKey();
  const newDay=state.homeDay!==day;
  state.homeDay=day;
  try{localStorage.setItem(DAY_KEY,day)}catch{}
  if(!quiet||newDay){
    host.innerHTML='';state.homePage=1;state.homeDiscover=false;state.discoverPage=0;state.discoverSort=0;
    state.homeSeen=new Set();
  }
  const progress=progressList();
  const rows=[...(progress.length?[['Continue Watching',null]]:[]),...HOME_ROWS];
  for(const [name,path] of rows){
    let items=[];
    if(name==='Continue Watching'){
      items=progress.map(x=>({...x,__resume:true,media_type:x.media_type||'movie'}));
    }else if(name==='For You'){
      try{items=await fetchForYou(18)}catch(e){items=[]}
    }else if(!path){
      items=saved().slice(0,12).map(x=>({...x,media_type:x.media_type||'movie'}));
    }else{
      try{
        const d=await api(path);
        items=(d.results||[]).filter(x=>x.poster_path).slice(0,18).map(x=>({...x,media_type:x.media_type||rowDefaultType(path)}));
      }catch(e){if(quiet)continue;continue}
    }
    items.forEach(x=>state.homeSeen.add((x.media_type||'movie')+':'+x.id));
    const existing=quiet?host.querySelector(`.home-row[data-row="${name}"]`):null;
    if(!items.length){
      if(existing)existing.remove();
      continue;
    }
    if(existing)fillHomeRow(existing,items);
    else appendHomeRow(name,items);
  }
  updateSentinel();
  if(!quiet||newDay)setTimeout(autoLoad,80);
}

/* Endless home feed: daily trending first, then interest-based discover pages. */
async function fetchHomeDiscover(){
  const sortList=['popularity.desc','vote_average.desc','primary_release_date.desc'];
  const g=topGenres(3);
  for(let attempt=0;attempt<3;attempt++){
    state.discoverPage=(state.discoverPage||0)+1;
    const mix=state.discoverPage%2?'movie':'tv';
    const sort=sortList[(state.discoverSort||0)%sortList.length];
    try{
      let d=await api(`/discover/${mix}?sort_by=${sort}&page=${state.discoverPage}${g.length?'&with_genres='+g.join('|'):''}`);
      let raw=(d.results||[]).filter(x=>x.poster_path).map(x=>({...x,media_type:x.media_type||mix}));
      const key=x=>(x.media_type||'movie')+':'+x.id;
      let fresh=raw.filter(x=>!state.homeSeen.has(key(x)));
      if(!raw.length||(d.total_pages&&state.discoverPage>=d.total_pages)){state.discoverPage=0;state.discoverSort=(state.discoverSort||0)+1}
      if(fresh.length){
        fresh.slice(0,18).forEach(x=>state.homeSeen.add(key(x)));
        return fresh.slice(0,18);
      }
    }catch(e){}
  }
  return [];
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
    let items=[];
    try{
      if(!state.homeDiscover&&next<=20){
        const d=await api(`/trending/all/day?page=${next}`);
        items=(d.results||[]).filter(x=>x.poster_path&&x.media_type!=='person').slice(0,18).map(x=>({...x,media_type:x.media_type||'movie'}));
        if(items.length)state.homePage=next;
        if(!items.length||(d.total_pages&&next>=d.total_pages))state.homeDiscover=true;
        items.forEach(x=>state.homeSeen.add((x.media_type||'movie')+':'+x.id));
      }else{
        state.homeDiscover=true;
        items=await fetchHomeDiscover();
      }
      if(items.length)appendHomeRow(state.homeDiscover?'More for You':'More to Explore',items);
    }catch(e){
      try{items=await fetchHomeDiscover()}catch{}
      if(items.length)appendHomeRow('More for You',items);
    }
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
  const d=await api('/trending/all/day');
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
  addInterest(m,1.5);
  $('#detailTitle').textContent=title(m);
  $('#detailType').textContent=(m.media_type||'movie').toUpperCase();
  $('#detailMeta').textContent=`★ ${Number(m.vote_average||0).toFixed(1)}   ·   ${year(m)}   ·   ${(m.genres||[]).slice(0,3).map(g=>g.name).join(' / ')}`;
  $('#detailOverview').textContent=m.overview||'No description available.';
  $('#detailBackdrop').style.backgroundImage=`url(${IMG}w1280${m.backdrop_path||m.poster_path||''})`;
  $('#detail').classList.remove('hidden');
  $('#detailSave').textContent=saved().some(y=>y.id===m.id)?'✓ In My List':'＋ My List';
  $('#detailShare').textContent='↗ Share';
  /* Deep link: the address bar keeps this title so the link can be shared. */
  try{history.replaceState(null,'','?id='+encodeURIComponent(m.id)+'&type='+encodeURIComponent(m.media_type||'movie'))}catch(e){}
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

function closeDetails(){
  $('#detail').classList.add('hidden');
  try{history.replaceState(null,'',location.pathname)}catch(e){}
}
$('#closeDetail').onclick=closeDetails;
$('#detail').onclick=e=>{if(e.target===$('#detail'))closeDetails()};
$('#detailShare').onclick=async()=>{
  const m=state.selected;if(!m)return;
  const url=location.origin+location.pathname+'?id='+encodeURIComponent(m.id)+'&type='+encodeURIComponent(m.media_type||'movie');
  const b=$('#detailShare');
  try{
    if(navigator.share){await navigator.share({title:title(m),url});return}
  }catch(e){if(e&&e.name==='AbortError')return}
  try{
    await navigator.clipboard.writeText(url);
    b.textContent='✓ Link copied';
    setTimeout(()=>{b.textContent='↗ Share'},1600);
  }catch(e){
    window.prompt('Copy this link:',url);
  }
};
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
/* Auto landscape on phones: open the player fullscreen and lock landscape.
   When the browser blocks the lock (for example iPhone Safari), rotate the
   player with CSS so it still shows in landscape. */
let landscapeToken=0;
function isPortraitPhone(){
  try{
    return matchMedia('(orientation:portrait)').matches
      && matchMedia('(pointer:coarse)').matches
      && Math.min(screen.width,screen.height)<=900;
  }catch(e){return false}
}
function unlockOrientation(){
  try{screen.orientation&&screen.orientation.unlock&&screen.orientation.unlock()}catch(e){}
}
async function enterLandscape(){
  const token=++landscapeToken;
  playerModal.classList.remove('force-landscape');
  try{
    if(!document.fullscreenElement&&playerModal.requestFullscreen){
      await playerModal.requestFullscreen({navigationUI:'hide'});
    }
  }catch(e){}
  /* Closed or re-opened while fullscreen was pending: drop the stale request. */
  if(token!==landscapeToken||playerModal.classList.contains('hidden')){
    if(document.fullscreenElement===playerModal)document.exitFullscreen?.().catch(()=>{});
    return;
  }
  let locked=false;
  try{
    if(screen.orientation&&screen.orientation.lock&&isPortraitPhone()){
      await screen.orientation.lock('landscape');
      locked=true;
    }
  }catch(e){}
  if(token!==landscapeToken||playerModal.classList.contains('hidden')){
    unlockOrientation();
    return;
  }
  if(!locked&&isPortraitPhone())playerModal.classList.add('force-landscape');
}
function exitLandscape(){
  landscapeToken++;
  playerModal.classList.remove('force-landscape');
  unlockOrientation();
  if(document.fullscreenElement===playerModal)document.exitFullscreen?.().catch(()=>{});
}
document.addEventListener('fullscreenchange',()=>{
  if(!document.fullscreenElement)exitLandscape();
});
function showPlayer(){
  playerModal.classList.remove('hidden');
  document.body.classList.add('player-open');
  try{playerFrame.focus()}catch{}
  enterLandscape();
}
function streamoraHidePlayer(){
  exitLandscape();
  playerModal.classList.add('hidden');
  document.body.classList.remove('player-open');
  try{playerFrame.contentWindow?.streamoraPlayer?.stop?.()}catch{}
  /* Refresh home rows so Continue Watching shows the title just played. */
  if(state.view==='home'&&!state.query&&!state.genre&&brandPage.classList.contains('hidden'))loadHomeRows(true);
}
function streamoraToggleFullscreen(){
  if(document.fullscreenElement)document.exitFullscreen?.().catch(()=>{});
  else enterLandscape();
}
function startMoviePlayback(m){saveProgress(m);showPlayer();callPlayer('startMovie',{id:m.id,title:title(m)})}
function playLive(c){showPlayer();callPlayer('startLive',{id:c.id,name:c.name,url:c.url,group:c.group})}
function startTvPlayback(m){
  const p=progressFor(m);
  const resume=Number(p?.season)>0&&Number(p?.episode)>0?{season:p.season,episode:p.episode}:null;
  saveProgress(m,resume||{});
  showPlayer();
  callPlayer('startTv',{id:m.id,title:title(m),season:resume?.season,episode:resume?.episode,seasons:(m.seasons||[]).filter(s=>s.season_number>0).map(s=>({season_number:s.season_number}))});
}
/* The player iframe reports the episode it starts, so Continue Watching stays right. */
window.addEventListener('message',e=>{
  if(!playerFrame.contentWindow||e.source!==playerFrame.contentWindow)return;
  const d=e.data;
  if(!d||d.type!=='streamora-progress')return;
  const cur=progressList().find(y=>Number(y.id)===Number(d.id)&&y.media_type==='tv');
  if(cur)saveProgress(cur,{season:Number(d.season)||cur.season,episode:Number(d.episode)||cur.episode});
});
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
  const dayChanged=state.homeDay!==todayKey();
  /* New day: rebuild all home content from today's trending lists. */
  if(dayChanged){await Promise.all([refreshHero(),loadHomeRows(false)]);}
  else await Promise.all([refreshHero(),loadHomeRows(true)]);
}
setInterval(autoRefreshHome,AUTO_REFRESH_MS);
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&Date.now()-lastHomeRefresh>=AUTO_REFRESH_MS)autoRefreshHome();
});
window.addEventListener('online',()=>{if(Date.now()-lastHomeRefresh>=AUTO_REFRESH_MS)autoRefreshHome()});

/* ZEVRYN About page: opens from the brand button next to search. */
const brandPage=$('#brandPage');
let zpRevealObserver=null;
function zpSetupReveal(){
  if(zpRevealObserver)return;
  const items=brandPage.querySelectorAll('.zp-reveal');
  if(!('IntersectionObserver' in window)){items.forEach(el=>el.classList.add('in'));return}
  zpRevealObserver=new IntersectionObserver(entries=>{
    entries.forEach(en=>{if(en.isIntersecting){en.target.classList.add('in');zpRevealObserver.unobserve(en.target)}});
  },{root:brandPage,rootMargin:'0px 0px -40px 0px',threshold:.06});
  items.forEach(el=>zpRevealObserver.observe(el));
}
function zpScrollTo(id){
  const el=document.getElementById(id);
  if(el)el.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});
}
function openBrand(){
  brandPage.classList.remove('hidden');
  document.body.classList.add('brand-open');
  zpSetupReveal();
  brandPage.scrollTop=0;
  try{$('#brandClose').focus()}catch{}
}
function closeBrand(){
  brandPage.classList.add('hidden');
  document.body.classList.remove('brand-open');
  try{$('#brandBtn').focus()}catch{}
}
$('#brandBtn').addEventListener('click',openBrand);
$('#brandClose').addEventListener('click',closeBrand);
brandPage.addEventListener('click',e=>{
  const a=e.target.closest('[data-zp-link]');
  if(!a)return;
  e.preventDefault();
  zpScrollTo(a.dataset.zpLink);
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!brandPage.classList.contains('hidden'))closeBrand()});

/* Sync across devices via the Worker /api/sync route (needs a KV binding). */
const SYNC_CODE_KEY='streamora-sync-code';
const syncPanel=$('#syncPanel'),syncCode=$('#syncCode'),syncMsg=$('#syncMsg');
function syncSetMsg(text,isErr){syncMsg.textContent=text||'';syncMsg.classList.toggle('err',!!isErr)}
function syncOpen(){syncCode.value=localStorage.getItem(SYNC_CODE_KEY)||'';syncSetMsg('');syncPanel.classList.remove('hidden');try{syncCode.focus()}catch{}}
function syncClose(){syncPanel.classList.add('hidden');try{$('#syncBtn').focus()}catch{}}
function syncGather(){return {list:saved(),interest:loadInterest(),progress:progressList(),savedAt:Date.now()}}
function syncApply(data){
  if(!data||typeof data!=='object')throw Error('Saved data is not valid.');
  if(Array.isArray(data.list))store(data.list);
  if(data.interest&&typeof data.interest==='object'&&!Array.isArray(data.interest))saveInterest(data.interest);
  if(Array.isArray(data.progress))try{localStorage.setItem(PROGRESS_KEY,JSON.stringify(data.progress.slice(0,12)))}catch{}
  render();
  if(state.view==='home'&&!state.query&&!state.genre)loadHomeRows(false);
  const sp=$('#detailSave');
  if(sp&&state.selected)sp.textContent=saved().some(y=>y.id===state.selected.id)?'✓ In My List':'＋ My List';
}
async function syncRequest(method,body){
  const url=method==='GET'?'/api/sync?code='+encodeURIComponent(body.code):'/api/sync';
  let r;
  try{r=await fetch(url,method==='GET'?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}
  catch(e){throw Error('Sync server is not reachable.')}
  let d=null;try{d=await r.json()}catch{}
  if(!r.ok||!d||d.ok===false)throw Error((d&&d.error)||'Sync server is not reachable.');
  return d;
}
$('#syncBtn').onclick=syncOpen;
$('#syncClose').onclick=syncClose;
syncPanel.addEventListener('click',e=>{if(e.target===syncPanel)syncClose()});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!syncPanel.classList.contains('hidden'))syncClose()});
$('#syncUpload').onclick=async()=>{
  const code=syncCode.value.trim();
  if(code.length<8){syncSetMsg('Use at least 8 letters or numbers.',true);return}
  syncSetMsg('Uploading…');
  try{
    await syncRequest('POST',{code,data:syncGather()});
    localStorage.setItem(SYNC_CODE_KEY,code);
    syncSetMsg('Saved. Use the same code on your other device.');
  }catch(e){syncSetMsg(e.message||'Upload failed.',true)}
};
$('#syncDownload').onclick=async()=>{
  const code=syncCode.value.trim();
  if(code.length<8){syncSetMsg('Use at least 8 letters or numbers.',true);return}
  syncSetMsg('Downloading…');
  try{
    const d=await syncRequest('GET',{code});
    syncApply(d.data);
    localStorage.setItem(SYNC_CODE_KEY,code);
    syncSetMsg('Downloaded. This device now has the same list.');
  }catch(e){syncSetMsg(e.message||'Download failed.',true)}
};

/* PWA: install the app shell for home-screen use and offline load. */
if('serviceWorker' in navigator){window.addEventListener('load',()=>{navigator.serviceWorker.register('sw.js').catch(()=>{})})}

/* Boot */
render();
heroLoad();
genres();
loadHomeRows();
/* Open the title from a shared link (?id=...&type=movie|tv). */
(function openDeepLink(){
  try{
    const p=new URLSearchParams(location.search);
    const id=Number(p.get('id'));
    const type=p.get('type')==='tv'?'tv':'movie';
    if(id>0)details({id,media_type:type});
  }catch(e){}
})();
window.addEventListener('scroll',()=>document.querySelector('.headers')?.classList.toggle('scrolled',window.scrollY>10),{passive:true});
