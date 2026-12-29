import json
import os
from pathlib import Path

import requests
from bs4 import BeautifulSoup

BASE = 'https://belvedere.crm.easy-beaute.com'
OUT = Path(__file__).resolve().parent / 'official-clients'
UID = int(os.environ.get('OFFICIAL_CLIENT_ID', '794'))

session = requests.Session()
session.headers['User-Agent'] = 'Mozilla/5.0 RelookingClientReadonlySync/1.0'
response = session.post(BASE + '/admin/authenticate/login', data={'login': os.environ['OFFICIAL_LOGIN'], 'passwd': os.environ['OFFICIAL_PASSWORD'], 'submit': 'Connexion'}, timeout=30)
response.raise_for_status()
if 'id="passwd"' in response.text:
    raise RuntimeError('Authentification officielle refusée')
response = session.get(BASE + f'/account/user/edit/id/{UID}', timeout=60)
response.raise_for_status()
(OUT / f'client-{UID}.html').write_text(response.text, encoding='utf-8')
soup = BeautifulSoup(response.text, 'html.parser')

def clean(value):
    return ' '.join(str(value or '').replace('\xa0', ' ').split())

def field_value(field):
    if field.name == 'select':
        selected = field.select_one('option[selected]') or field.select_one('option')
        return {'value': selected.get('value') if selected else None, 'text': clean(selected.get_text(' ', strip=True)) if selected else ''}
    if field.name == 'textarea':
        return clean(field.get_text())
    return field.get('value')

forms = []
for form in soup.select('form'):
    fields = []
    for field in form.select('input,select,textarea'):
        fields.append({'tag': field.name, 'name': field.get('name'), 'id': field.get('id'), 'type': field.get('type'), 'value': field_value(field), 'checked': field.has_attr('checked'), 'class': field.get('class')})
    forms.append({'action': form.get('action'), 'method': form.get('method'), 'fields': fields})

tables = []
for table in soup.select('table'):
    panel = table.find_parent('div', class_='panel')
    title = clean(panel.select_one('.panel-title').get_text(' ', strip=True)) if panel and panel.select_one('.panel-title') else ''
    rows = []
    for row in table.select('tr'):
        cells = [clean(cell.get_text(' ', strip=True)) for cell in row.find_all(['th', 'td'], recursive=False)]
        if cells:
            rows.append(cells)
    if rows:
        tables.append({'title': title, 'rows': rows})

links = []
for anchor in soup.select('a[href]'):
    href = anchor.get('href', '')
    if any(word in href for word in ('/account/', '/billing/', '/planning/', '/calendar/')):
        item = {'text': clean(anchor.get_text(' ', strip=True)), 'title': anchor.get('title'), 'href': href}
        if item not in links:
            links.append(item)

summary = {
    'uid': UID,
    'url': response.url,
    'headings': [clean(x.get_text(' ', strip=True)) for x in soup.select('h1,h2,h3,h4,.panel-title,.nav-tabs a')],
    'forms': forms,
    'tables': tables,
    'links': links,
    'text': clean(soup.get_text(' ', strip=True)),
}
(OUT / f'client-{UID}-probe.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({'uid': UID, 'headings': summary['headings'], 'forms': forms, 'tables': tables, 'links': links}, ensure_ascii=False, indent=2))
