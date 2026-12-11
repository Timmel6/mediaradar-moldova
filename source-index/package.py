import json, zipfile
from pathlib import Path
d=Path('.')
parts={'feed':'feed-index.json','bench':'benchmark-index.json'}
data={k:json.loads((d/f).read_text()) for k,f in parts.items()}
for j in data.values():j.pop('errors',None)
inline=json.dumps(data,ensure_ascii=False).replace('<','\\u003c').replace('>','\\u003e').replace('&','\\u0026')
html=(d/'demo-template.html').read_text().replace('__DATA__',inline)
(d/'MediaRadar_Демо.html').write_text(html)
with zipfile.ZipFile('MediaRadar_Свой_индекс.zip','w',compression=zipfile.ZIP_DEFLATED) as z:
 for f in ('MediaRadar_Демо.html','README.md','collect_article_links.py','package.py','demo-template.html','benchmark.txt',*parts.values()):
  z.write(f)
print({k:{'scanned':len(v['scanned']),'posts':len(v['posts'])} for k,v in data.items()})
