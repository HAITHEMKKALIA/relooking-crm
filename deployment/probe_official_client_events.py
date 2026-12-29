import json
import os
from pathlib import Path

import requests
from bs4 import BeautifulSoup

BASE = 'https://belvedere.crm.easy-beaute.com'
OUT = Path(__file__).resolve().parent / 'official-clients'
UID = int(os.environ.get('OFFICIAL_CLIENT_ID', '794'))
PATH = os.environ.get('OFFICIAL_EVENTS_PATH', f'/account/event/index/id/{UID}')

session = requests.Session()
session.headers['User-Agent'] = 'Mozilla/5.0 RelookingClientReadonlySync/1.0'
response = session.post(BASE + '/admin/authenticate/login', data={'login': os.environ['OFFICIAL_LOGIN'], 'passwd': os.environ['OFFICIAL_PASSWORD'], 'submit': 'Connexion'}, timeout=30)
response.raise_for_status()
if 'id="passwd"' in response.text:
    raise RuntimeError('Authentification officielle refusée')
response = session.get(BASE + PATH, timeout=60)
response.raise_for_status()
(OUT / f'client-{UID}-events.html').write_text(response.text, encoding='utf-8')
soup = BeautifulSoup(response.text, 'html.parser')

def clean(value):
    return ' '.join(str(value or '').replace('\xa0', ' ').split())

tables = []
for table in soup.select('table'):
    panel = table.find_parent('div', class_='panel')
    title = clean(panel.select_one('.panel-title').get_text(' ', strip=True)) if panel and panel.select_one('.panel-title') else ''
    rows = []
    for row in table.select('tr'):
        cells = row.find_all(['th', 'td'], recursive=False)
        if not cells:
            continue
        links = [{'text': clean(a.get_text(' ', strip=True)), 'title': a.get('title'), 'href': a.get('href')} for a in row.select('a[href]')]
        rows.append({'cells': [clean(cell.get_text(' ', strip=True)) for cell in cells], 'class': row.get('class'), 'links': links})
    if rows:
        tables.append({'title': title, 'rows': rows})
forms = [{'action': form.get('action'), 'method': form.get('method'), 'fields': [{'name': field.get('name'), 'value': field.get('value'), 'type': field.get('type')} for field in form.select('input,select')]} for form in soup.select('form')]
links = [{'text': clean(a.get_text(' ', strip=True)), 'href': a.get('href')} for a in soup.select('a[href]') if '/account/event' in a.get('href', '')]
summary = {'url': response.url, 'headings': [clean(x.get_text(' ', strip=True)) for x in soup.select('h1,h2,h3,.panel-title')], 'tables': tables, 'forms': forms, 'eventLinks': links, 'textTail': clean(soup.get_text(' ', strip=True))[-1600:]}
(OUT / f'client-{UID}-events-probe.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(summary, ensure_ascii=False, indent=2))
