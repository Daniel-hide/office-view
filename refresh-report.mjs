import {readFile, writeFile} from 'node:fs/promises';

const news = [
  {name:'연합뉴스 마켓+', category:'market', url:'https://yna.co.kr/rss/market.xml', hosts:['yna.co.kr']},
  {name:'연합인포맥스 증권', category:'market', url:'https://news.einfomax.co.kr/rss/S1N2.xml', hosts:['news.einfomax.co.kr']},
  {name:'연합뉴스 경제', category:'economy', url:'https://yna.co.kr/rss/economy.xml', hosts:['yna.co.kr']},
  {name:'한국은행', category:'economy', url:'https://bok.or.kr/portal/bbs/B0000501/news.rss?menuNo=201264', hosts:['bok.or.kr']},
  {name:'연합인포맥스 해외주식', category:'world', url:'https://news.einfomax.co.kr/rss/S1N21.xml', hosts:['news.einfomax.co.kr']},
];
const labels = {market:'국내 증시·종목', economy:'경제 뉴스', world:'해외 시장'};
const tz = 'Asia/Seoul';
const day = d => new Intl.DateTimeFormat('sv-SE',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
const clock = d => new Intl.DateTimeFormat('sv-SE',{timeZone:tz,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(d);
const closeHeadline = s => /(?:코스피|코스닥|KOSPI|KOSDAQ|증시).{0,60}(?:마감|종가)|(?:마감|종가).{0,60}(?:코스피|코스닥|KOSPI|KOSDAQ|증시)/i.test(s);
const entities = {amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ', middot:'·'};
const decode = s => s.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/gi,(full,k)=>{
  if (k[0]!=='#') return entities[k.toLowerCase()] ?? full;
  const n=k[1]?.toLowerCase()==='x'?parseInt(k.slice(2),16):Number(k.slice(1));
  return n>0&&n<=0x10FFFF ? String.fromCodePoint(n) : '';
});
const clean = s => decode(decode(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1')).replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim();
const tag = (s,k) => s.match(new RegExp('<'+k+'\\b[^>]*>([\\s\\S]*?)<\\/'+k+'>','i'))?.[1] ?? '';
export function parseFeed(xml,feed,now) {
  const entries=[];
  for (const item of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const title=clean(tag(item[1],'title')).slice(0,180);
    const date = new Date(clean(tag(item[1],'pubDate') || tag(item[1],'dc:date')));
    if (!title || !Number.isFinite(date.getTime()) || +date>+now+300000 || +now-+date>4*86400000) continue;
    const link=clean(tag(item[1],'link'));
    if (!link) continue;
    try {
      const url=new URL(link,feed.url);
      if (url.protocol!=='https:' && url.protocol!=='http:') continue;
      if (url.username || url.password || url.port || !feed.hosts.some(h=>url.hostname===h || url.hostname===`www.${h}` || url.hostname===`m.${h}`)) continue;
      entries.push({title,url:url.href.replace(/^http:/,'https:'),source:feed.name,category:feed.category,published:day(date),time:clock(date),ms:+date});
    } catch { /* Skip invalid links. */ }
  }
  return entries;
}
export function choose(entries,now) {
  const today=day(now), unique=new Map();
  for (const row of entries.sort((a,b)=>b.ms-a.ms)) {
    const key=row.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
    if (!unique.has(key)) unique.set(key,row);
  }
  const rows=[...unique.values()];
  const domestic=rows.filter(r=>r.category==='market' && r.published===today);
  const close=domestic.filter(r=>closeHeadline(r.title) && r.time>='15:25');
  if (!close.length) return null;
  const chosen=[...close.slice(0,3),...domestic.filter(r=>!close.includes(r)).slice(0,6),...rows.filter(r=>r.category==='economy').slice(0,5),...rows.filter(r=>r.category==='world').slice(0,5)];
  return chosen.map((r,i)=>({...r,id:i+1}));
}
async function loadNews(now) {
  const groups=await Promise.all(news.map(async feed=>{
    try {
      const res=await fetch(feed.url,{signal:AbortSignal.timeout(18000),headers:{'User-Agent':'DanMarketReport/1.0 (RSS reader)'}});
      if (!res.ok) throw new Error(String(res.status));
      const body=await res.text();
      if (body.length>2_000_000) throw new Error('oversize');
      return parseFeed(body,feed,now);
    } catch { console.warn(`${feed.name}: feed unavailable`); return []; }
  }));
  return choose(groups.flat(),now);
}
const esc = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const md = value => String(value).replace(/[\r\n]+/g,' ').replace(/[\\[\]()*_`!|<>]/g,'\\$&');
const sections = (rows,items) => Object.entries(labels).map(([key,title])=>({title,entries:items
  ? items.filter(i=>i.category===key).map(i=>({text:i.text,sources:[...new Set(i.ids)].map(id=>rows.find(r=>r.id===id))}))
  : rows.filter(r=>r.category===key).slice(0,5).map(r=>({text:r.title,sources:[r]}))})).filter(s=>s.entries.length);
export function renderReport(rows,items,now,seedLabel) {
  const date=day(now), label=seedLabel??(items?'AI 요약 · 공개 RSS 제목 기준':'기사 링크 모음 · AI 미사용');
  const blocks=sections(rows,items);
  const sourceName=r=>`${r.source} · ${r.published} ${r.time}`;
  const note='기사 게시 시각은 한국시간입니다. 기사 원문을 열어 세부 내용과 실제 거래일을 확인하세요. 투자 권유가 아닙니다.';
  const markdown=`<!-- report-date:${date} -->\n# 댄의 경제·증시 보고서\n\n${date} ${clock(now)} KST · ${label}\n\n`+blocks.map(s=>`## ${s.title}\n\n`+s.entries.map(e=>`- ${md(e.text)} (${e.sources.map(r=>`[${md(sourceName(r))}](<${r.url.replace(/[<>]/g,c=>encodeURIComponent(c))}>)`).join(', ')})`).join('\n')).join('\n\n')+`\n\n${note}\n`;
  const html=`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>댄의 경제·증시 보고서</title><style>body{margin:0;background:#edf2f8;color:#172b47;font:16px/1.6 system-ui,sans-serif}main{max-width:690px;margin:24px auto;padding:18px 20px;background:#fffaf3;border-radius:14px}h1{font-size:1.55rem;line-height:1.25;margin:0}.meta{color:#445a77;font-size:.9rem}h2{font-size:1.12rem;margin:1.3em 0 .35em}section{border-top:1px solid #d4deec}ul{padding-left:1.3em}li{margin:.55em 0}a{color:#204c87;overflow-wrap:anywhere}@media(max-width:740px){main{margin:12px}}</style><main><nav aria-label="사무실"><a href="./">← 사무실로 돌아가기</a></nav><h1>댄의 경제·증시 보고서</h1><p class="meta"><time datetime="${esc(now.toISOString())}">${date} ${clock(now)} KST</time> · ${esc(label)}</p>`+blocks.map(s=>`<section><h2>${esc(s.title)}</h2><ul>`+s.entries.map(e=>`<li>${esc(e.text)} <small>${e.sources.map(r=>`<a href="${esc(r.url)}" rel="noopener noreferrer">${esc(sourceName(r))}</a>`).join(' · ')}</small></li>`).join('')+`</ul></section>`).join('')+`<p class="meta">${esc(note)}</p></main></html>\n`;
  return {markdown,html};
}

const now=new Date();
const prior=await readFile('report.html','utf8');
if (prior.includes('<time datetime=') && prior.includes('>'+day(now)+' ')) {
  console.log('Today’s report is already available.');
} else {
  const rows=await loadNews(now);
  if (!rows) { console.log('No confirmed closing news; retaining the previous report.'); }
  else { await writeFile('report.html',renderReport(rows,null,now).html,'utf8'); }
}
