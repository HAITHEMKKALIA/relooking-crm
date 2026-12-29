import datetime as dt
import json
import os
import re
from pathlib import Path

import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'official-update-20261223-24'
OUT.mkdir(exist_ok=True)
OFFICIAL = 'https://belvedere.crm.easy-beaute.com'
DEV = 'https://3oldpput6j5ns.kimi.place'
DATES = ('23/12/2026', '24/12/2026')


def clean(value):
    return re.sub(r'\s+', ' ', str(value or '').replace('\xa0', ' ')).strip()


def official_session():
    session = requests.Session()
    session.headers['User-Agent'] = 'Mozilla/5.0 RelookingReadonlyDeltaAudit/1.0'
    response = session.post(OFFICIAL + '/admin/authenticate/login', data={
        'login': os.environ['OFFICIAL_LOGIN'], 'passwd': os.environ['OFFICIAL_PASSWORD'], 'submit': 'Connexion'
    }, timeout=30)
    response.raise_for_status()
    if 'id="passwd"' in response.text:
        raise RuntimeError('Authentification officielle refusée')
    return session


def get(session, path):
    response = session.get(OFFICIAL + path, timeout=90)
    response.raise_for_status()
    if 'id="passwd"' in response.text:
        raise RuntimeError('Session officielle expirée : ' + path)
    return response.text


def dev_session():
    response = requests.post(DEV + '/api/auth/login', json={
        'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']
    }, timeout=30)
    response.raise_for_status()
    token = response.json().get('token')
    if not token:
        raise RuntimeError('Jeton développeur absent')
    session = requests.Session()
    session.headers['Authorization'] = 'Bearer ' + token
    return session


def main():
    official = official_session()
    billing_html = get(official, '/billing/index?start=01%2F01%2F2021&end=31%2F12%2F2026')
    (OUT / 'official-billing-list.html').write_text(billing_html, encoding='utf-8')
    soup = BeautifulSoup(billing_html, 'html.parser')
    invoices = []
    seen = set()
    for anchor in soup.select('a[href*="/billing/index/see/id/"]'):
        href = anchor.get('href', '')
        match = re.search(r'/see/id/(\d+)', href)
        row = anchor.find_parent('tr')
        if not match or not row:
            continue
        uid = int(match.group(1))
        if uid in seen:
            continue
        seen.add(uid)
        cells = [clean(cell.get_text(' ', strip=True)) for cell in row.find_all(['th', 'td'], recursive=False)]
        links = [{'text': clean(a.get_text(' ', strip=True)), 'href': a.get('href'), 'title': a.get('title')} for a in row.select('a[href]')]
        if any(date in ' '.join(cells) for date in DATES):
            invoices.append({'uid': uid, 'cells': cells, 'links': links, 'rowClass': row.get('class') or []})
    print(json.dumps({'officialInvoicesOnTargetDates': len(invoices), 'rows': invoices}, ensure_ascii=False, indent=2), flush=True)
    (OUT / 'official-invoices-target.json').write_text(json.dumps({'count': len(invoices), 'rows': invoices}, ensure_ascii=False, indent=2), encoding='utf-8')

    planning_html = get(official, '/planning/index')
    (OUT / 'official-planning-index.html').write_text(planning_html, encoding='utf-8')
    planning_soup = BeautifulSoup(planning_html, 'html.parser')
    planning_links = []
    for anchor in planning_soup.select('a[href]'):
        href = anchor.get('href', '')
        if 'planning' in href and href not in [item['href'] for item in planning_links]:
            planning_links.append({'text': clean(anchor.get_text(' ', strip=True)), 'href': href, 'title': anchor.get('title')})
    forms = [{'action': form.get('action'), 'method': form.get('method'), 'fields': [{'name': field.get('name'), 'value': field.get('value'), 'type': field.get('type')} for field in form.select('[name]')]} for form in planning_soup.select('form')]
    (OUT / 'planning-navigation.json').write_text(json.dumps({'links': planning_links, 'forms': forms}, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'planningLinks': planning_links[:40], 'planningForms': forms}, ensure_ascii=False, indent=2), flush=True)

    dev = dev_session()
    dev_invoices = dev.get(DEV + '/api/business/invoices?full=1', timeout=120)
    dev_invoices.raise_for_status()
    dev_appointments = dev.get(DEV + '/api/business/appointments?from=2026-12-23&to=2026-12-24', timeout=120)
    dev_appointments.raise_for_status()
    local_invoices = dev_invoices.json().get('items', [])
    local_appointments = dev_appointments.json().get('items', [])
    target_local_invoices = [row for row in local_invoices if str(row.get('issued_at') or '').startswith(('2026-12-23', '2026-12-24')) or str(row.get('modified_at') or '').startswith(('2026-12-23', '2026-12-24'))]
    (OUT / 'dev-before.json').write_text(json.dumps({'invoices': local_invoices, 'appointments': local_appointments}, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'devInvoicesOnTargetDates': len(target_local_invoices), 'devAppointmentsOnTargetDates': len(local_appointments)}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
