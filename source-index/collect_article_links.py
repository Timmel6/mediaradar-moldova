"""Read publisher feeds/pages and index only direct Facebook links, never Facebook HTML."""
import argparse, json, re, time, unicodedata
import xml.etree.ElementTree as ET
from collections import defaultdict
from datetime import datetime, timezone
from html import unescape
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit, urljoin, urlunsplit, parse_qs, urlencode
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.robotparser import RobotFileParser

UA='MediaRadarPilot/0.1'
PUBLISHERS={
 'HotNews':['https://hotnews.md/feed/'],
 'NewsMaker':['https://newsmaker.md/ru/feed','https://newsmaker.md/ro/feed'],
 'Radio Moldova':['https://radiomoldova.md/'],
 'Moldova 1':['https://moldova1.md/'],
}
BENCHMARK_HOSTS={'hotnews.md','radiomoldova.md','moldova1.md','w.moldpres.md','www.moldpres.md','spzh.eu','evz.ro'}
HOSTS=BENCHMARK_HOSTS|{urlsplit(u).hostname for us in PUBLISHERS.values() for u in us}
FB={'facebook.com','www.facebook.com','m.facebook.com','web.facebook.com','mbasic.facebook.com'}
ID=r'(?:[0-9]+|pfbid[A-Za-z0-9]+)'
clock={}; robots={}
class NoRedirect(HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs): return None
opener=build_opener(NoRedirect())
def clean_http(url):
 p=urlsplit(url)
 if p.scheme!='https' or p.hostname not in HOSTS or p.username or p.password or p.port not in (None,443):raise ValueError('external publisher URL')
 return p
def raw_get(url):
 p=clean_http(url)
 wait=clock.get(p.hostname,0)-time.monotonic()
 if wait>0:time.sleep(wait)
 try:
  with opener.open(Request(url,headers={'User-Agent':UA}),timeout=8) as r:
   b=r.read(2_000_001)
   if len(b)>2_000_000: raise ValueError('page exceeds size limit')
   return b.decode(r.headers.get_content_charset() or 'utf-8','replace')
 finally:clock[p.hostname]=time.monotonic()+.35
def get(url):
 for _ in range(3):
  p=clean_http(url); origin='https://'+p.hostname
  if origin not in robots:
   rp=RobotFileParser()
   try: rp.parse(raw_get(origin+'/robots.txt').splitlines())
   except HTTPError as e:
    if e.code not in (404,410):raise
    rp.parse([])
   robots[origin]=rp
  if not robots[origin].can_fetch(UA,url):raise ValueError('robots.txt disallows this URL')
  try:return raw_get(url)
  except HTTPError as e:
   target=e.headers.get('Location')
   if e.code not in (301,302,303,307,308) or not target:raise
   url=urljoin(url,target)
 raise ValueError('too many redirects')

def fb_link(raw, depth=0):
 try:
  u=urlsplit(unescape(raw).strip())
  if u.hostname not in FB or u.scheme not in {'https','http'} or u.username or u.password or u.port:return None
  path=u.path.rstrip('/'); qs=parse_qs(u.query); args={}
  if path in {'/plugins/post.php','/plugins/video.php'} and depth==0:
   return fb_link(qs.get('href',[''])[0],1)
  m=re.fullmatch(r'/(?:[^/]+/)?(?:groups/[^/]+/)?(posts|permalink|videos|photos|reels?)/(?:[^/]+/)*('+ID+')',path,re.I)
  if m:
   k=m[1].lower();kind='video' if k.startswith(('reel','video')) else 'photo' if k=='photos' else 'post'
   key=kind+':'+m[2]
  elif path in {'/story.php','/permalink.php','/watch','/video.php','/photo','/photo.php'}:
   name='story_fbid' if path in {'/story.php','/permalink.php'} else 'v' if path in {'/watch','/video.php'} else 'fbid'
   v=qs.get(name,[''])[0]
   if not re.fullmatch(ID,v,re.I):return None
   args[name]=v
   if name=='story_fbid':
    author=qs.get('id',[''])[0]
    if not author.isdigit():return None
    args['id']=author
   key={'story_fbid':'post','v':'video','fbid':'photo'}[name]+':'+v
  elif re.fullmatch(r'/share/(?:p|v|r)/[A-Za-z0-9_-]+',path):
   key='share:'+path
  else:return None
  return key,urlunsplit(('https','www.facebook.com',path,urlencode(args),''))
 except (TypeError,ValueError):return None

class Article(HTMLParser):
 def __init__(self):
  super().__init__(convert_charrefs=True); self.links=[]; self.urls=[]; self.meta={}; self.title=[]; self.in_title=False
 def handle_starttag(self,tag,attrs):
  at=dict(attrs)
  if tag=='title':self.in_title=True
  if tag=='meta':
   key=at.get('property') or at.get('name') or at.get('itemprop')
   if key and at.get('content'):self.meta.setdefault(key,at['content'])
  if tag=='a' and at.get('href'): self.urls.append(at['href'])
  for k in ('href','src','data-href','data-src'):
   if at.get(k):
    link=fb_link('https:'+at[k] if at[k].startswith('//') else at[k])
    if link:self.links.append(link)
 def handle_endtag(self,tag):
  if tag=='title':self.in_title=False
 def handle_data(self,data):
  if self.in_title:self.title.append(data)
def parse(html):
 p=Article();p.feed(html);return p

def discover(feed, page, limit):
 if page.lstrip().startswith('<?xml') or page.lstrip().startswith('<rss'):
  root=ET.fromstring(page)
  return [(i.findtext('link'),i.findtext('title',''),i.findtext('pubDate','')) for i in root.findall('.//item')[:limit] if i.findtext('link')]
 out=[]; seen=set()
 for raw in parse(page).urls:
  absolute=urljoin(feed,raw);u=urlsplit(absolute)
  if u.hostname!=urlsplit(feed).hostname or not re.match(r'/p/\d+',u.path):continue
  canonical=urlunsplit((u.scheme,u.netloc,u.path,'',''))
  if canonical not in seen:seen.add(canonical);out.append((canonical,'',''))
 return out[:limit]

def index(entries):
 results={}; scanned=[]; errors=[]
 for label,url,title,date in entries:
  try:
   p=parse(get(url))
   title=(p.meta.get('og:title') or title or ''.join(p.title)).strip()[:240]
   date=p.meta.get('article:published_time') or p.meta.get('datePublished') or date
   hits=dict(p.links); scanned.append((label,url,len(hits)))
   for key,link in hits.items():
    post=results.setdefault(key,{'url':link,'sources':[]})
    if not any(s['article']==url for s in post['sources']):
     post['sources'].append({'publisher':label,'article':url,'title':title,'article_date':date})
  except Exception as e:errors.append((url,str(e)))
 return list(results.values()),scanned,errors

def terms(s):
 s=''.join(c for c in unicodedata.normalize('NFD',s.lower().replace('ё','е')) if not unicodedata.combining(c))
 return {x for x in re.findall(r'[^\W\d_]{4,}',s) if x not in {'которые','чтобы','после','будет','также','время','dupa','asupra','pentru','care'}}
def score(title, query):
 words=terms(title)
 return sum(any(x==y or len(x)>=6 and len(y)>=6 and x[:5]==y[:5] for y in words) for x in query)
def find(posts,text):
 qs=[terms(line) for line in text.splitlines() if terms(line)]
 found=[]
 for p in posts:
  s=max((score(src['title'],q) for q in qs for src in p['sources']),default=0)
  if s>=2:found.append((s,p))
 return [p for _,p in sorted(found,key=lambda x:-x[0])]

if __name__=='__main__':
 ap=argparse.ArgumentParser()
 ap.add_argument('mode',choices=['feeds','articles','search'])
 ap.add_argument('items',nargs='*')
 ap.add_argument('--limit',type=int,default=6)
 ap.add_argument('--out',default='feed-index.json')
 a=ap.parse_args()
 if a.mode=='search':
  print(json.dumps(find(json.loads(Path(a.out).read_text())['posts'],'\n'.join(a.items)),ensure_ascii=False,indent=2))
 else:
  inputs=[]; problems=[]
  if a.mode=='articles':
   inputs=[(urlsplit(u).hostname,u,'','') for u in a.items]
  else:
   for label,feeds in PUBLISHERS.items():
    for feed in feeds:
     try:inputs.extend((label,*entry) for entry in discover(feed,get(feed),a.limit))
     except Exception as e:problems.append((feed,str(e)))
  posts,scanned,errors=index(inputs)
  out={'captured_utc':datetime.now(timezone.utc).isoformat(),'posts':posts,'scanned':scanned,'errors':problems+errors}
  Path(a.out).write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n')
  print('discovered',len(inputs),'read',len(scanned),'articles with posts',sum(bool(row[2]) for row in scanned),'unique links',len(posts),'errors',len(out['errors']),flush=True)
