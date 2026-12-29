import importlib.util
import json
import os
import re
from pathlib import Path

import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'official-update-20261225'
OUT.mkdir(exist_ok=True)
DEV = 'https://3oldpput6j5ns.kimi.place'
TARGET_DATE = '25/12/2026'
TARGET_ISO = '2026-12-25'

spec = importlib.util.spec_from_file_location('client_extract', ROOT / 'extract_official_clients.py')
extract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(extract)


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


def dev_get(session, path):
    response = session.get(DEV + path, timeout=120)
    response.raise_for_status()
    return response.json()


def client_audit(dev):
    rows = []
    expected = None
    for page in range(1, 30):
        html = extract.get(f'/account/user/index?page={page}&per=100')
        soup = BeautifulSoup(html, 'html.parser')
        text = extract.clean(soup.get_text(' ', strip=True))
        match = re.search(r'(?<![\d/])(\d{1,4})\s+clients?\s+au\s+total', text, re.I)
        if match:
            expected = int(match.group(1))
        table = next((table for table in soup.select('table') if 'Civilité' in extract.clean(table.get_text(' ', strip=True)) and 'Newsletter' in extract.clean(table.get_text(' ', strip=True))), None)
        if table is None:
            raise RuntimeError(f'Table clients absente page {page}')
        page_rows = []
        for tr in table.select('tr'):
            cells = tr.find_all(['th', 'td'], recursive=False)
            if len(cells) != 10 or extract.clean(cells[0].get_text(' ', strip=True)) == 'Status':
                continue
            anchor = tr.select_one('a[href*="/account/user/edit/id/"]')
            if not anchor:
                continue
            uid_match = re.search(r'/edit/id/(\d+)', anchor.get('href', ''))
            if not uid_match:
                continue
            values = [extract.clean(cell.get_text(' ', strip=True)) for cell in cells]
            page_rows.append({'officialUid': int(uid_match.group(1)), 'kind': values[0], 'civility': values[1], 'lastName': values[2], 'firstName': values[3], 'origin': values[4], 'location': values[5], 'phoneListing': values[6], 'page': page})
        rows.extend(page_rows)
        print(json.dumps({'clientPage': page, 'rows': len(rows), 'expected': expected}), flush=True)
        if not page_rows or (expected is not None and len(rows) >= expected):
            break
    unique = {int(row['officialUid']): row for row in rows}
    if expected is None or len(rows) != expected or len(unique) != expected:
        raise RuntimeError(f'Liste officielle incomplète : {len(rows)} lignes, {len(unique)} UID, attendu {expected}')

    clients = []
    offset = 0
    while True:
        data = dev_get(dev, f'/api/business/clients?limit=100&offset={offset}')
        batch = data.get('items', [])
        clients.extend(batch)
        if len(batch) < 100:
            break
        offset += 100
    dev_by_uid = {int(row['official_uid']): row for row in clients if row.get('official_uid') is not None}
    report = {'officialCount': expected, 'devClientCount': len(clients), 'devOfficialUidCount': len(dev_by_uid), 'missingInDev': [], 'extraOfficialUidsInDev': sorted(set(dev_by_uid) - set(unique)), 'identityDifferences': []}
    for uid, official in unique.items():
        local = dev_by_uid.get(uid)
        if not local:
            report['missingInDev'].append({'officialUid': uid, **official})
            continue
        fields = [('kind', 'kind'), ('civility', 'civility'), ('lastName', 'last_name'), ('firstName', 'first_name')]
        diff = [{'field': left, 'official': official[left], 'dev': local.get(right)} for left, right in fields if extract.clean(official[left]).casefold() != extract.clean(local.get(right)).casefold()]
        if diff:
            report['identityDifferences'].append({'officialUid': uid, 'differences': diff})
    (OUT / 'official-client-list.json').write_text(json.dumps({'count': expected, 'rows': list(unique.values())}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'dev-clients-before.json').write_text(json.dumps({'count': len(clients), 'clients': clients}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'client-comparison-before.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    return report


def planning_audit(dev):
    response = extract.session().get(extract.BASE + '/planning', params={'date': TARGET_DATE, 'to_date': TARGET_DATE}, timeout=90)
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
        cells = [extract.clean(cell.get_text(' ', strip=True)) for cell in tr.find_all(['th', 'td'], recursive=False)]
        links = [{'text': extract.clean(a.get_text(' ', strip=True)), 'href': a.get('href'), 'title': a.get('title')} for a in tr.select('a[href]')]
        rows.append({'officialEventId': event_id, 'cells': cells, 'links': links, 'rowClass': tr.get('class') or []})
    result = {'url': response.url, 'count': len(rows), 'rows': rows}
    (OUT / 'official-planning-target.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    return result


def invoice_audit():
    html = extract.get('/billing/index?start=01%2F01%2F2021&end=31%2F12%2F2026')
    (OUT / 'official-billing-list.html').write_text(html, encoding='utf-8')
    soup = BeautifulSoup(html, 'html.parser')
    rows = []
    seen = set()
    for anchor in soup.select('a[href*="/billing/index/see/id/"]'):
        href = anchor.get('href', '')
        match = re.search(r'/see/id/(\d+)', href)
        tr = anchor.find_parent('tr')
        if not match or not tr:
            continue
        uid = int(match.group(1))
        if uid in seen:
            continue
        seen.add(uid)
        cells = [extract.clean(cell.get_text(' ', strip=True)) for cell in tr.find_all(['th', 'td'], recursive=False)]
        links = [{'text': extract.clean(a.get_text(' ', strip=True)), 'href': a.get('href'), 'title': a.get('title')} for a in tr.select('a[href]')]
        rows.append({'officialUid': uid, 'cells': cells, 'links': links, 'rowClass': tr.get('class') or []})
    target = [row for row in rows if TARGET_DATE in ' '.join(row['cells'])]
    (OUT / 'official-invoice-list-all.json').write_text(json.dumps({'count': len(rows), 'rows': rows}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'official-invoices-target.json').write_text(json.dumps({'count': len(target), 'rows': target}, ensure_ascii=False, indent=2), encoding='utf-8')
    return target


def main():
    dev = dev_session()
    clients = client_audit(dev)
    planning = planning_audit(dev)
    invoices = invoice_audit()
    dev_invoices = dev_get(dev, '/api/business/invoices?full=1').get('items', [])
    dev_appointments = dev_get(dev, f'/api/business/appointments?from={TARGET_ISO}&to={TARGET_ISO}').get('items', [])
    (OUT / 'dev-before.json').write_text(json.dumps({'invoices': dev_invoices, 'appointments': dev_appointments}, ensure_ascii=False, indent=2), encoding='utf-8')
    summary = {
        'officialClients': clients['officialCount'], 'devClients': clients['devClientCount'],
        'missingClients': [row['officialUid'] for row in clients['missingInDev']],
        'identityDifferenceCount': len(clients['identityDifferences']),
        'officialAppointments': planning['count'], 'devAppointments': len(dev_appointments),
        'officialInvoicesOnTargetDate': len(invoices), 'devInvoicesTotal': len(dev_invoices),
    }
    (OUT / 'audit-summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)


if __name__ == '__main__':
    main()
