#!/usr/bin/env python3
"""Build a reproducible SQLite catalog from public, proof-backed page records."""
import argparse, csv, json, sqlite3, tempfile
from pathlib import Path
from urllib.parse import urlsplit

SCHEMA="""
CREATE TABLE facebook_pages (
    facebook_url TEXT PRIMARY KEY NOT NULL CHECK (facebook_url LIKE 'https://www.facebook.com/%'),
    outlet TEXT NOT NULL,
    website TEXT NOT NULL,
    region TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('media','local_community','municipal_news')),
    language TEXT NOT NULL,
    checked_utc TEXT NOT NULL
);
CREATE TABLE page_evidence (
    facebook_url TEXT NOT NULL REFERENCES facebook_pages(facebook_url),
    proof_url TEXT NOT NULL,
    proof_kind TEXT NOT NULL,
    PRIMARY KEY(facebook_url, proof_url)
);
CREATE TABLE pending_sites (
    site TEXT PRIMARY KEY NOT NULL,
    reason TEXT NOT NULL
);
CREATE TABLE user_community_candidates (
    facebook_url TEXT PRIMARY KEY NOT NULL,
    access_status TEXT NOT NULL CHECK (access_status = 'unverified')
);
CREATE INDEX ix_pages_outlet ON facebook_pages(outlet);
"""
def safe_site(url):
 p=urlsplit(url)
 return p.scheme=='https' and p.hostname and not p.username and not p.password
def build(source,target):
 target.parent.mkdir(parents=True,exist_ok=True)
 data=json.loads(source.read_text(encoding='utf-8'))
 with tempfile.TemporaryDirectory(dir=target.parent) as t:
  name=Path(t,'catalog.sqlite')
  with sqlite3.connect(name) as db:
   db.execute('PRAGMA foreign_keys = ON')
   db.executescript(SCHEMA)
   for p in data['pages']:
    assert safe_site(p['website']) and safe_site(p['facebook_url'])
    assert urlsplit(p['facebook_url']).hostname=='www.facebook.com'
    assert p['evidence']
    db.execute('INSERT INTO facebook_pages VALUES(?,?,?,?,?,?,?)',(p['facebook_url'],p['outlet'],p['website'],p['region'],p['kind'],p['language'],data['checked_utc']))
    for e in p['evidence']:
     assert safe_site(e['proof_url'])
     db.execute('INSERT INTO page_evidence VALUES(?,?,?)',(p['facebook_url'],e['proof_url'],e['proof_kind']))
   db.executemany('INSERT INTO pending_sites VALUES(?,?)',((p['site'],p['reason']) for p in data['pending']))
   supplied=source.with_name('user-community-candidates.json')
   if supplied.is_file():
    links=json.loads(supplied.read_text(encoding='utf-8')).get('links',[])
    for url in links:
     p=urlsplit(url)
     assert safe_site(url) and p.hostname=='www.facebook.com' and p.path.startswith('/groups/') and not p.query and not p.fragment
     db.execute("INSERT INTO user_community_candidates VALUES(?, 'unverified')",(url,))
   assert db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
   assert db.execute('SELECT count(*) FROM facebook_pages').fetchone()[0]==len(data['pages'])
  name.replace(target)
 print(f"{len(data['pages'])} pages, {len(data['pending'])} pending")
if __name__=='__main__':
 p=argparse.ArgumentParser()
 p.add_argument('--input',type=Path,default=Path(__file__).with_name('catalog.json'))
 p.add_argument('--output',type=Path,default=Path('catalog.sqlite'))
 a=p.parse_args()
 build(a.input.resolve(),a.output.resolve())
