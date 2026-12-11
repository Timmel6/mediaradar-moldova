import re,html,unicodedata,json,ssl
import concurrent.futures as cf
from datetime import datetime,timezone
from pathlib import Path
from urllib.parse import urlsplit,urlunsplit,parse_qs,urljoin
from urllib.request import Request,build_opener,HTTPRedirectHandler
from urllib.error import HTTPError
from urllib.robotparser import RobotFileParser
from lxml import html as lx

UA='MediaRadarCatalog/0.1'
FB={'facebook.com','www.facebook.com','m.facebook.com','web.facebook.com','fb.com','www.fb.com'}
RESERVED={'home','login','login.php','help','sharer','sharer.php','share','share.php','pages','people','p','groups','watch','post','posts','permalink','photos','photo','photo.php','reels','reel','events','plugins','dialog','business','story.php','marketplace','facebook','hashtag','l.php','policies','privacy','settings','public','share_channel','profile.php','creativecommons','developer','developers','gaming','l','ai','tr','notifications','ads','bookmarks','zero','unsupportedbrowser','report'}
def fb(raw):
 try:
  u=urlsplit(html.unescape(raw or '').strip().replace('\\/','/'))
  if u.scheme=='' and (raw or '').startswith('//'):u=urlsplit('https:'+raw)
  if u.scheme not in {'http','https'} or u.hostname not in FB or u.username or u.password or u.port:return
  p=u.path.strip('/');q=parse_qs(u.query)
  if p=='profile.php':
   i=q.get('id',[''])[0]
   if re.fullmatch(r'\d{5,19}',i):return 'https://www.facebook.com/profile.php?id='+i
  if re.fullmatch(r'(?i)(?:pages|people|p)/[\w%.-]+/(?:\d{5,19})',p):
   return 'https://www.facebook.com/profile.php?id='+p.split('/')[-1]
  if re.fullmatch(r'[A-Za-z0-9_.-]{3,140}',p) and p.lower() not in RESERVED and not p.lower().endswith('.php'):
   return 'https://www.facebook.com/'+p.lower()
 except (ValueError,TypeError):return None
def classify(a):
 markers=' '.join([a.get('aria-label',''),a.get('title',''),a.get('rel',''),a.get('class','')]+[z for el in list(a.iterancestors())[:5] for z in (el.tag,el.get('class',''),el.get('id',''),el.get('role',''))]).lower()
 if re.search(r'share|sharing|поделиться',markers):return None
 if re.search(r'\bme\b',a.get('rel','')):return 'publisher_rel_me'
 if re.search(r'header|footer|follow|social|facebook|navigation|topbar|menu|retea|contact',markers):return 'publisher_navigation'
 return None
def parse(body):
 d=lx.fromstring(body)
 hits={}
 for a in d.xpath('//a[@href]'):
  f=fb(a.get('href'));why=classify(a)
  if f and why:
   hits.setdefault(f,why)
 for script in d.xpath('//script[@type="application/ld+json"]'):
  try:j=json.loads(script.text or '')
  except (ValueError,TypeError):continue
  nodes=j if isinstance(j,list) else [j]
  for n in nodes:
   if isinstance(n,dict):
    self_nodes=[n]+(n.get('@graph',[]) if isinstance(n.get('@graph'),list) else [])
    if isinstance(n.get('publisher'),dict):self_nodes.append(n['publisher'])
    for entity in self_nodes:
     if not isinstance(entity,dict) or not re.search(r'Organization|Newspaper|NewsMedia|RadioStation|TelevisionStation',str(entity.get('@type','')),re.I):continue
     same=entity.get('sameAs',[]);same=[same] if isinstance(same,str) else same if isinstance(same,list) else []
     for raw in same:
      if isinstance(raw,str) and (f:=fb(raw)):hits[f]='publisher_sameAs'
 title=d.xpath('string(//meta[@property="og:site_name"]/@content)').strip() or d.xpath('string(//title)').strip()
 return hits,' '.join(title.split())[:120]
class SafeRedirect(HTTPRedirectHandler):
 def __init__(self,host):self.host=host
 def redirect_request(self,req,fp,code,msg,headers,newurl):
  new=urlsplit(newurl)
  if new.scheme!='https' or (new.hostname or '').removeprefix('www.')!=self.host or new.username or new.password or new.port not in (None,443):
   raise ValueError('redirect to a different domain')
  return super().redirect_request(req,fp,code,msg,headers,newurl)
def scan(row):
 h,meta=row
 op=build_opener(SafeRedirect(h))
 def get(url,lim):
  with op.open(Request(url,headers={'User-Agent':UA}),timeout=6) as r:
   page=r.read(lim+1)
   if len(page)>lim:raise ValueError('page exceeds size limit')
   return page,r.geturl()
 fail=None
 for domain in [h,'www.'+h]:
  u=urlsplit(meta['website']);root='https://'+domain
  url=root+(u.path if u.path and u.path!='/index.php' else '/')
  try:
   rp=RobotFileParser()
   try:body,_=get(root+'/robots.txt',250000);rp.parse(body.decode('utf8','replace').splitlines())
   except HTTPError as e:
    if e.code not in (404,410):raise
    rp.parse([])
   if not rp.can_fetch(UA,url):return h,[], 'robots_disallowed'
   page,seen=get(url,2_500_000); urls,title=parse(page)
   if not urls:return h,[],'no_publisher_social_link'
   if re.search('^(domain for sale|index of|parking|welcome to nginx)|this domain (?:may be|is) for sale',title,re.I):return h,[],'parked_domain'
   label=meta['outlet']
   if label.lower().removeprefix('www.')==h or len(label)>105:label=title or h
   return h,[dict(outlet=label,website=seen,facebook_url=f,proof_url=seen,proof_kind=p,region=meta['region'],language=meta['language'],directory=meta['sources']) for f,p in urls.items()],''
  except Exception as e:fail=f'{type(e).__name__}: {str(e)[:90]}'
 return h,[],fail
if __name__=='__main__':
 seeds=json.loads(Path('publisher_candidates.json').read_text())
 results=[]; unresolved={}
 with cf.ThreadPoolExecutor(max_workers=20) as pool:
  futures=[pool.submit(scan,row) for row in seeds.items()]
  for i,f in enumerate(cf.as_completed(futures),1):
   h,rows,why=f.result();results.extend(rows)
   if why:unresolved[h]=why
   if i%15==0:print('Scanned',i,'links',len(results),flush=True)
 candidates=sorted(results,key=lambda x:x['facebook_url'])
 Path('found.json').write_text(json.dumps(candidates,ensure_ascii=False,indent=2)+'\n')
 Path('unresolved.json').write_text(json.dumps(unresolved,ensure_ascii=False,indent=2)+'\n')
 print('Total',len(seeds),len(candidates),len({r['facebook_url'] for r in candidates}))
