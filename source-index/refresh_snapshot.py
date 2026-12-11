"""Merge a successful publisher collection into a bounded public snapshot."""
import json, re, sys
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
from collect_article_links import fb_link
incoming,dest=map(Path,sys.argv[1:3])
data=json.loads(incoming.read_text(encoding='utf-8'))
if not data['scanned']:
    raise SystemExit('No articles read; keeping last usable snapshot.')
old=json.loads(dest.read_text(encoding='utf-8')) if dest.exists() else {}
now=datetime.now(timezone.utc)
threshold=now-timedelta(days=90)
def parse(s):
    try:
        d=datetime.fromisoformat(s.replace('Z','+00:00'))
    except (ValueError,AttributeError):
        try:d=parsedate_to_datetime(s)
        except (ValueError,TypeError):return None
    return d.replace(tzinfo=timezone.utc) if d.tzinfo is None else d
saved={}
for incoming_set, fallback in [(old.get('posts',[]),old.get('updated_utc','')),(data['posts'],data['captured_utc'])]:
    for item in incoming_set:
        v=fb_link(item['url'])
        if not v:continue
        idx,url=v
        for row in item['sources']:
            article=urlsplit(row['article'])
            if article.scheme!='https' or article.username or article.password:continue
            observed=parse(row.get('discovered_utc',fallback))
            if observed is None or observed<threshold:continue
            date=parse(row.get('article_date',''))
            cleaned=urlunsplit((article.scheme,article.netloc,article.path,urlencode([(k,v) for k,v in parse_qsl(article.query) if not k.startswith('utm_')]),''))
            record=dict(article=cleaned,title=row['title'][:240],publisher=row['publisher'][:120],article_date=date.isoformat() if date else '',discovered_utc=observed.isoformat())
            post=saved.setdefault(idx,dict(url=url,sources={}))
            post['sources'][cleaned]=record
posts=[dict(url=p['url'],sources=sorted(p['sources'].values(),key=lambda a:a['discovered_utc'],reverse=True)[:12]) for p in saved.values()]
posts.sort(key=lambda p:max(a['discovered_utc'] for a in p['sources']),reverse=True)
out=dict(schema_version=1,updated_utc=data['captured_utc'],scanned_count=len(data['scanned']),posts=posts[:3500])
tmp=dest.with_suffix('.tmp')
tmp.write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
tmp.replace(dest)
