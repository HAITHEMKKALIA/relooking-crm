import concurrent.futures
import datetime as dt
import json
import os
import re
import threading
import time
from pathlib import Path

import requests
from bs4 import BeautifulSoup

BASE = 'https://belvedere.crm.easy-beaute.com'
OUT = Path(__file__).resolve().parent / 'official-clients'
OUT.mkdir(exist_ok=True)
LISTING = OUT / 'client-list.json'
CHECKPOINT = OUT / 'client-details.jsonl'
FINAL = OUT / 'client-details.json'
LOGIN = os.environ['OFFICIAL_LOGIN']
PASSWORD = os.environ['OFFICIAL_PASSWORD']
THREAD_LOCAL = threading.local()
MONTHS = {
    'janvier': 1, 'février': 2, 'fevrier': 2, 'mars': 3, 'avril': 4, 'mai': 5, 'juin': 6,
    'juillet': 7, 'août': 8, 'aout': 8, 'septembre': 9, 'octobre': 10, 'novembre': 11, 'décembre': 12, 'decembre': 12,
}


def clean(value):
    return re.sub(r'\s+', ' ', str(value or '').replace('\xa0', ' ')).strip()


def money(value):
    text = clean(value).replace('DT', '').replace('€', '').replace(' ', '').replace(',', '.')
    try:
        return float(text)
    except ValueError:
        return None


def session():
    if not hasattr(THREAD_LOCAL, 'session'):
        current = requests.Session()
        current.headers['User-Agent'] = 'Mozilla/5.0 RelookingClientReadonlySync/1.0'
        response = current.post(BASE + '/admin/authenticate/login', data={'login': LOGIN, 'passwd': PASSWORD, 'submit': 'Connexion'}, timeout=30)
        response.raise_for_status()
        if 'id="passwd"' in response.text:
            raise RuntimeError('Authentification officielle refusée')
        THREAD_LOCAL.session = current
    return THREAD_LOCAL.session


def get(path):
    response = session().get(BASE + path, timeout=60)
    response.raise_for_status()
    if 'id="passwd"' in response.text:
        if hasattr(THREAD_LOCAL, 'session'):
            del THREAD_LOCAL.session
        raise RuntimeError('Session officielle expirée')
    return response.text


def panel_title(table):
    panel = table.find_parent('div', class_='panel')
    title = panel.select_one('.panel-title') if panel else None
    return clean(title.get_text(' ', strip=True)) if title else ''


def table_rows(table):
    rows = []
    for row in table.select('tr'):
        cells = row.find_all(['th', 'td'], recursive=False)
        if not cells:
            continue
        links = [{'text': clean(a.get_text(' ', strip=True)), 'title': a.get('title'), 'href': a.get('href')} for a in row.select('a[href]')]
        rows.append({'cells': [clean(cell.get_text(' ', strip=True)) for cell in cells], 'class': row.get('class') or [], 'links': links})
    return rows


def extract_listing():
    rows = []
    expected = None
    for page in range(1, 30):
        html = get(f'/account/user/index?page={page}&per=100')
        (OUT / f'client-list-page-{page}.html').write_text(html, encoding='utf-8')
        soup = BeautifulSoup(html, 'html.parser')
        text = clean(soup.get_text(' ', strip=True))
        match = re.search(r'(?<![\d/])(\d{1,4})\s+clients?\s+au\s+total', text, re.I)
        if match:
            expected = int(match.group(1))
        table = next((table for table in soup.select('table') if 'Civilité' in clean(table.get_text(' ', strip=True)) and 'Newsletter' in clean(table.get_text(' ', strip=True))), None)
        if table is None:
            raise RuntimeError(f'Table clients absente page {page}')
        page_rows = []
        for tr in table.select('tr'):
            cells = tr.find_all(['th', 'td'], recursive=False)
            if len(cells) != 10 or clean(cells[0].get_text(' ', strip=True)) == 'Status':
                continue
            anchor = tr.select_one('a[href*="/account/user/edit/id/"]')
            if not anchor:
                continue
            uid_match = re.search(r'/edit/id/(\d+)', anchor.get('href', ''))
            if not uid_match:
                continue
            values = [clean(cell.get_text(' ', strip=True)) for cell in cells]
            page_rows.append({
                'officialUid': int(uid_match.group(1)), 'kind': values[0], 'civility': values[1],
                'lastName': values[2], 'firstName': values[3], 'origin': values[4], 'location': values[5],
                'phoneListing': values[6], 'smsListing': values[7], 'newsletterListing': values[8],
                'page': page,
            })
        rows.extend(page_rows)
        print(json.dumps({'listingPage': page, 'pageRows': len(page_rows), 'totalRows': len(rows), 'expected': expected}), flush=True)
        if not page_rows or (expected is not None and len(rows) >= expected):
            break
    unique = {int(row['officialUid']): row for row in rows}
    result = {'fetchedAt': dt.datetime.now(dt.timezone.utc).isoformat(), 'source': '/account/user/index?per=100', 'expectedCount': expected, 'count': len(unique), 'rows': list(unique.values())}
    LISTING.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    if expected != 1060 or len(rows) != expected or len(unique) != expected:
        raise RuntimeError(f'Liste incomplète ou dupliquée: attendu={expected}, lignes={len(rows)}, UID={len(unique)}')
    return result


def selected_value(form, name):
    field = form.select_one(f'select[name="{name}"]')
    if field:
        option = field.select_one('option[selected]') or field.select_one('option')
        return {'id': clean(option.get('value')) if option else '', 'label': clean(option.get_text(' ', strip=True)) if option else ''}
    return None


def input_value(form, name):
    fields = form.select(f'[name="{name}"]')
    if not fields:
        return None
    checked = [field for field in fields if field.has_attr('checked')]
    field = checked[-1] if checked else fields[-1]
    if field.name == 'textarea':
        return clean(field.get_text())
    return clean(field.get('value'))


def checkbox(form, name):
    field = form.select_one(f'input[type="checkbox"][name="{name}"]')
    return bool(field and field.has_attr('checked'))


def radio_label(form, name):
    field = form.select_one(f'input[name="{name}"][checked]')
    if not field:
        return {'value': input_value(form, name), 'label': ''}
    label = form.find('label', attrs={'for': field.get('id')}) if field.get('id') else None
    return {'value': clean(field.get('value')), 'label': clean(label.get_text(' ', strip=True)) if label else ''}


def parse_invoices(soup):
    table = next((table for table in soup.select('table') if panel_title(table).startswith('Historique des factures')), None)
    result = []
    if not table:
        return result
    for row in table_rows(table):
        cells = row['cells']
        if len(cells) != 8 or cells[0] == 'Date':
            continue
        href = next((link['href'] for link in row['links'] if '/billing/index/see/id/' in (link.get('href') or '')), '')
        uid = re.search(r'/see/id/(\d+)', href or '')
        result.append({'officialUid': int(uid.group(1)) if uid else None, 'number': cells[2], 'date': cells[0], 'employee': cells[1], 'articles': cells[3], 'total': money(cells[4]), 'remaining': money(cells[5]), 'comment': cells[6], 'statusClass': row['class'], 'detailUrl': href})
    return result


def parse_exchanges(soup):
    table = next((table for table in soup.select('table') if panel_title(table).startswith('Echanges')), None)
    result = []
    if not table:
        return result
    for tr in table.select('tr'):
        if tr.select_one('#comment-exchange') or tr.select_one('textarea'):
            continue
        cells = tr.find_all(['th', 'td'], recursive=False)
        values = [clean(cell.get_text(' ', strip=True)) for cell in cells]
        if len(values) >= 3 and re.match(r'\d{2}/\d{2}/\d{4}', values[0]):
            result.append({'date': values[0], 'comment': values[1], 'action': values[2], 'cells': values})
    return result


def parse_statistics(soup):
    heading = next((item for item in soup.select('.panel-heading') if clean(item.get_text(' ', strip=True)).startswith('Statistiques')), None)
    panel = heading.find_parent('div', class_='panel') if heading else None
    if not panel:
        return {'title': '', 'items': []}
    items = []
    for li in panel.select('li.list-group-item'):
        badge = li.select_one('.badge')
        value = clean(badge.get_text(' ', strip=True)) if badge else ''
        label = clean(li.get_text(' ', strip=True))
        if value and label.endswith(value):
            label = clean(label[:-len(value)])
        items.append({'label': label, 'value': value})
    return {'title': clean(heading.get_text(' ', strip=True)), 'items': items}


def french_date(value):
    match = re.search(r'(\d{1,2})\s+([A-Za-zÀ-ÿ]+)\s+(\d{4})', clean(value))
    if not match:
        return None
    month = MONTHS.get(match.group(2).lower())
    return f'{int(match.group(3)):04d}-{month:02d}-{int(match.group(1)):02d}' if month else None


def parse_appointments(html, uid):
    soup = BeautifulSoup(html, 'html.parser')
    table = next((table for table in soup.select('table') if 'Nombre de prestations' in panel_title(table)), None)
    if not table:
        table = next((table for table in soup.select('table') if 'Numéro bon' in clean(table.get_text(' ', strip=True)) and 'Séances' in clean(table.get_text(' ', strip=True))), None)
    if not table:
        raise RuntimeError(f'Table rendez-vous absente pour UID {uid}')
    result = []
    for row in table_rows(table):
        cells = row['cells']
        if len(cells) != 11 or cells[1] == 'Date':
            continue
        links = row['links']
        detail = next((link['href'] for link in links if '/planning/index/detail/id/' in (link.get('href') or '')), '')
        event_match = re.search(r'/detail/id/(\d+)', detail or '')
        if not event_match:
            event_match = next((re.search(r'/eid/(\d+)', link.get('href') or '') for link in links if re.search(r'/eid/(\d+)', link.get('href') or '')), None)
        event_id = int(event_match.group(1)) if event_match else None
        invoice_href = next((link['href'] for link in links if '/billing/index/see/id/' in (link.get('href') or '')), '')
        invoice_uid = re.search(r'/see/id/(\d+)', invoice_href or '')
        invoice_text = next((link['text'] for link in links if 'Facture n°' in link.get('text', '')), '')
        invoice_number = re.search(r'Facture\s*n°\s*(\S+)', invoice_text)
        activity_href = next((link['href'] for link in links if '/activity/index/edit/id/' in (link.get('href') or '')), '')
        activity_id = re.search(r'/edit/id/(\d+)', activity_href or '')
        subscription_href = next((link['href'] for link in links if '/sid/' in (link.get('href') or '')), '')
        subscription_id = re.search(r'/sid/(\d+)', subscription_href or '')
        session_text = clean(re.sub(r'Facture\s*n°\s*\S+', '', cells[8]))
        count = re.search(r'(\d+|nc)\s*/\s*(\d+)', session_text, re.I)
        times = re.match(r'(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})', cells[2])
        result.append({
            'officialEventId': event_id, 'sourceRef': f'OFFICIAL_EVENT:{event_id}' if event_id else None,
            'clientOfficialUid': uid, 'billingState': cells[0], 'date': french_date(cells[1]), 'dateLabel': cells[1],
            'startTime': times.group(1) if times else None, 'endTime': times.group(2) if times else None,
            'timeLabel': cells[2], 'service': cells[3], 'activityId': int(activity_id.group(1)) if activity_id else None,
            'voucherNumber': cells[4], 'employee': cells[5], 'comment': cells[6], 'room': cells[7],
            'sessionsLabel': session_text, 'sessionIndex': None if not count or count.group(1).lower() == 'nc' else int(count.group(1)),
            'sessionTotal': int(count.group(2)) if count else None, 'invoiceOfficialUid': int(invoice_uid.group(1)) if invoice_uid else None,
            'invoiceNumber': invoice_number.group(1) if invoice_number else None, 'status': cells[9],
            'subscriptionId': int(subscription_id.group(1)) if subscription_id else None,
            'detailUrl': detail, 'invoiceUrl': invoice_href, 'rowClass': row['class'], 'rawCells': cells,
        })
    title = panel_title(table)
    declared = re.search(r'Nombre de prestations\s+(\d+)', title)
    if declared and int(declared.group(1)) != len(result):
        raise RuntimeError(f'Rendez-vous incomplets UID {uid}: {len(result)}/{declared.group(1)}')
    return result


def fetch_client(item):
    uid = int(item['officialUid'])
    last_error = None
    for attempt in range(3):
        try:
            html = get(f'/account/user/edit/id/{uid}')
            soup = BeautifulSoup(html, 'html.parser')
            form = soup.select_one('form[action="/account/user/add"]')
            if not form or not form.select_one('[name="lastname"]'):
                raise RuntimeError(f'Formulaire client absent UID {uid}')
            title = clean(soup.select_one('h2.panel-title').get_text(' ', strip=True)) if soup.select_one('h2.panel-title') else ''
            ca_match = re.search(r'CA Total\s+encaissé\s*:\s*([\d\s]+,\d{2})\s*DT', title)
            events_html = get(f'/account/event/index/id/{uid}')
            appointments = parse_appointments(events_html, uid)
            detail = {
                'officialUid': uid, 'sourceRef': f'OFFICIAL_CLIENT:{uid}', 'listing': item,
                'kind': (selected_value(form, 'type') or {}).get('label') or item.get('kind'),
                'kindId': (selected_value(form, 'type') or {}).get('id'),
                'civility': input_value(form, 'civility') or item.get('civility'),
                'lastName': input_value(form, 'lastname'), 'firstName': input_value(form, 'firstname'),
                'address': input_value(form, 'address'), 'postalCode': input_value(form, 'postal_code'),
                'city': input_value(form, 'city'), 'country': input_value(form, 'country'), 'email': input_value(form, 'email'),
                'phone': input_value(form, 'phone'), 'mobile': input_value(form, 'smartphone'),
                'mobileTerritory': selected_value(form, 'territory'), 'mobileCountryCode': input_value(form, 'phone_code'),
                'otherPhone': input_value(form, 'phone_bis'), 'origin': selected_value(form, 'origin_id'),
                'ageRange': selected_value(form, 'age_id'), 'birthday': input_value(form, 'birthday'),
                'reliability': radio_label(form, 'fiabilite'), 'vaccination': radio_label(form, 'vaccine'),
                'satisfaction': input_value(form, 'satisfaction'), 'accountingCode': input_value(form, 'code'),
                'constraint': input_value(form, 'constraint'), 'loyaltyPoints': input_value(form, 'points'),
                'employee': selected_value(form, 'staff_id'), 'comments': input_value(form, 'comment'),
                'smsAccepted': checkbox(form, 'sms'), 'newsletterAccepted': checkbox(form, 'newsletter'),
                'totalRevenueCollected': money(ca_match.group(1)) if ca_match else None,
                'totalRevenueCollectedLabel': ca_match.group(0) if ca_match else '',
                'exchanges': parse_exchanges(soup), 'followup': {
                    'id': input_value(form, 'fid'), 'age': selected_value(form, 'str_age'), 'height': selected_value(form, 'height'),
                    'activity': selected_value(form, 'activity'), 'wish': selected_value(form, 'wish'), 'size': selected_value(form, 'size'),
                    'weight': selected_value(form, 'weight'), 'shape': selected_value(form, 'shape'), 'skin': selected_value(form, 'skin'),
                },
                'statistics': parse_statistics(soup), 'invoices': parse_invoices(soup), 'appointments': appointments,
            }
            if not detail['lastName'] or not detail['firstName']:
                raise RuntimeError(f'Identité client incomplète UID {uid}')
            return detail
        except Exception as error:
            last_error = str(error)
            time.sleep(1.5 * (attempt + 1))
    return {'officialUid': uid, 'error': last_error or 'unknown_error'}


def main():
    listing = extract_listing()
    items = listing['rows']
    expected = {int(item['officialUid']) for item in items}
    details = {}
    if CHECKPOINT.exists():
        for line in CHECKPOINT.read_text(encoding='utf-8').splitlines():
            if not line.strip():
                continue
            item = json.loads(line)
            uid = int(item['officialUid'])
            if uid in expected and not item.get('error'):
                details[uid] = item
    pending = [item for item in items if int(item['officialUid']) not in details]
    print(json.dumps({'expected': len(expected), 'resumed': len(details), 'pending': len(pending)}), flush=True)
    completed = 0
    with CHECKPOINT.open('a', encoding='utf-8') as checkpoint:
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
            futures = {executor.submit(fetch_client, item): int(item['officialUid']) for item in pending}
            for future in concurrent.futures.as_completed(futures):
                uid = futures[future]
                try:
                    item = future.result()
                except Exception as error:
                    item = {'officialUid': uid, 'error': str(error)}
                checkpoint.write(json.dumps(item, ensure_ascii=False) + '\n')
                checkpoint.flush()
                if not item.get('error'):
                    details[uid] = item
                completed += 1
                if completed % 20 == 0 or completed == len(pending) or item.get('error'):
                    print(json.dumps({'processed': completed, 'valid': len(details), 'latestUid': uid, 'error': item.get('error')}), flush=True)
    ordered = [details[uid] for uid in [int(item['officialUid']) for item in items] if uid in details]
    errors = sorted(expected - set(details))
    result = {'fetchedAt': dt.datetime.now(dt.timezone.utc).isoformat(), 'count': len(ordered), 'clients': ordered, 'errors': errors}
    FINAL.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'done': len(ordered), 'appointments': sum(len(item['appointments']) for item in ordered), 'invoiceLinks': sum(len(item['invoices']) for item in ordered), 'errors': len(errors), 'errorUids': errors, 'file': str(FINAL)}), flush=True)
    if errors or len(ordered) != len(expected):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
