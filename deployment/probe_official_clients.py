import json
import os
from pathlib import Path

import requests
from bs4 import BeautifulSoup

BASE = 'https://belvedere.crm.easy-beaute.com'
OUT = Path(__file__).resolve().parent / 'official-clients'
OUT.mkdir(exist_ok=True)

session = requests.Session()
session.headers['User-Agent'] = 'Mozilla/5.0 RelookingClientReadonlySync/1.0'
response = session.post(
    BASE + '/admin/authenticate/login',
    data={'login': os.environ['OFFICIAL_LOGIN'], 'passwd': os.environ['OFFICIAL_PASSWORD'], 'submit': 'Connexion'},
    timeout=30,
)
response.raise_for_status()
if 'id="passwd"' in response.text:
    raise RuntimeError('Authentification officielle refusée')

response = session.get(BASE + '/', timeout=60)
response.raise_for_status()
(OUT / 'home.html').write_text(response.text, encoding='utf-8')
soup = BeautifulSoup(response.text, 'html.parser')
links = []
for anchor in soup.select('a[href]'):
    href = anchor.get('href', '')
    text = ' '.join(anchor.get_text(' ', strip=True).split())
    item = {'text': text, 'href': href}
    if item not in links:
        links.append(item)
client_links = [item for item in links if any(word in (item['text'] + ' ' + item['href']).lower() for word in ('client', 'customer'))]
result = {
    'url': response.url,
    'title': soup.title.get_text(' ', strip=True) if soup.title else '',
    'clientLinks': client_links,
    'allLinks': links,
}
(OUT / 'home-links.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({'url': result['url'], 'title': result['title'], 'clientLinks': client_links, 'linkCount': len(links)}, ensure_ascii=False, indent=2))

listing = session.get(BASE + '/account/user', timeout=60)
listing.raise_for_status()
(OUT / 'client-list-first.html').write_text(listing.text, encoding='utf-8')
list_soup = BeautifulSoup(listing.text, 'html.parser')
list_links = []
for anchor in list_soup.select('a[href]'):
    href = anchor.get('href', '')
    text = ' '.join(anchor.get_text(' ', strip=True).split())
    if '/account/user' in href or 'page' in href.lower():
        item = {'text': text, 'href': href}
        if item not in list_links:
            list_links.append(item)
tables = []
for table in list_soup.select('table'):
    rows = []
    for row in table.select('tr')[:8]:
        cells = [' '.join(cell.get_text(' ', strip=True).split()) for cell in row.find_all(['th', 'td'], recursive=False)]
        if cells:
            rows.append(cells)
    if rows:
        tables.append(rows)
forms = [{'action': form.get('action'), 'method': form.get('method'), 'inputs': [{'name': field.get('name'), 'type': field.get('type'), 'value': field.get('value')} for field in form.select('input,select')]} for form in list_soup.select('form')]
summary = {'url': listing.url, 'textTail': ' '.join(list_soup.get_text(' ', strip=True).split())[-2500:], 'links': list_links[-80:], 'tables': tables, 'forms': forms}
(OUT / 'client-list-probe.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(summary, ensure_ascii=False, indent=2))
