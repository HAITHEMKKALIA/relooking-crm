import json
import os
import re
from pathlib import Path

import requests
from bs4 import BeautifulSoup

BASE = 'https://belvedere.crm.easy-beaute.com'
OUT = Path(__file__).resolve().parent / 'official-update-20261223-24'
OUT.mkdir(exist_ok=True)


def clean(value):
    return re.sub(r'\s+', ' ', str(value or '').replace('\xa0', ' ')).strip()


session = requests.Session()
session.headers['User-Agent'] = 'Mozilla/5.0 RelookingReadonlyDeltaAudit/1.0'
login = session.post(BASE + '/admin/authenticate/login', data={
    'login': os.environ['OFFICIAL_LOGIN'], 'passwd': os.environ['OFFICIAL_PASSWORD'], 'submit': 'Connexion'
}, timeout=30)
login.raise_for_status()
if 'id="passwd"' in login.text:
    raise RuntimeError('Authentification officielle refusée')
response = session.get(BASE + '/planning', params={'date': '23/12/2026', 'to_date': '24/12/2026'}, timeout=90)
response.raise_for_status()
if 'id="passwd"' in response.text:
    raise RuntimeError('Session officielle expirée')
(OUT / 'official-planning-target.html').write_text(response.text, encoding='utf-8')
soup = BeautifulSoup(response.text, 'html.parser')
rows = []
seen = set()
for anchor in soup.select('a[href*="/planning/index/detail/id/"]'):
    href = anchor.get('href', '')
    match = re.search(r'/detail/id/(\d+)', href)
    tr = anchor.find_parent('tr')
    if not match or not tr:
        continue
    event_id = int(match.group(1))
    if event_id in seen:
        continue
    seen.add(event_id)
    cells = [clean(cell.get_text(' ', strip=True)) for cell in tr.find_all(['th', 'td'], recursive=False)]
    links = [{'text': clean(a.get_text(' ', strip=True)), 'href': a.get('href'), 'title': a.get('title')} for a in tr.select('a[href]')]
    rows.append({'officialEventId': event_id, 'cells': cells, 'links': links, 'rowClass': tr.get('class') or []})
result = {'url': response.url, 'count': len(rows), 'rows': rows}
(OUT / 'official-planning-target.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(result, ensure_ascii=False, indent=2))
