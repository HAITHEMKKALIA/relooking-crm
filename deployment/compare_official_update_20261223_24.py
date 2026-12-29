import json
import os
import re
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'official-update-20261223-24'
DEV = 'https://3oldpput6j5ns.kimi.place'
MONTHS = {'janv.': 1, 'févr.': 2, 'mars': 3, 'avr.': 4, 'mai': 5, 'juin': 6, 'juil.': 7, 'août': 8, 'sept.': 9, 'oct.': 10, 'nov.': 11, 'déc.': 12}


def norm(value):
    return re.sub(r'\s+', ' ', str(value or '').strip()).casefold()


def date_iso(value):
    match = re.match(r'(\d{1,2})\s+([^ ]+)\s+(\d{4})', value)
    if not match:
        raise ValueError(value)
    return f'{int(match[3]):04d}-{MONTHS[match[2]]:02d}-{int(match[1]):02d}'


def dev_login():
    response = requests.post(DEV + '/api/auth/login', json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']}, timeout=30)
    response.raise_for_status()
    token = response.json().get('token')
    if not token:
        raise RuntimeError('Jeton développeur absent')
    return {'Authorization': 'Bearer ' + token}


def parse_official(row, dev_by_event):
    cells = row['cells']
    if len(cells) != 11:
        raise RuntimeError(f'Ligne planning inattendue {row["officialEventId"]}: {len(cells)}')
    client_link = next((link for link in row['links'] if '/account/user/edit/id/' in (link.get('href') or '')), None)
    activity_link = next((link for link in row['links'] if '/activity/index/edit/id/' in (link.get('href') or '')), None)
    invoice_link = next((link for link in row['links'] if '/billing/index/see/id/' in (link.get('href') or '')), None)
    client_uid = re.search(r'/id/(\d+)', client_link['href']) if client_link else None
    activity_id = re.search(r'/id/(\d+)', activity_link['href']) if activity_link else None
    invoice_uid = re.search(r'/id/(\d+)', invoice_link['href']) if invoice_link else None
    invoice_number = re.search(r'Facture\s+n°\s*(\S+)', cells[8])
    count = re.search(r'(\d+|nc)\s*/\s*(\d+)', cells[8], re.I)
    start, end = re.match(r'(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})', cells[1]).groups()
    event_id = int(row['officialEventId'])
    existing = dev_by_event.get(event_id) or {}
    legacy_ref = existing.get('source_ref') if str(existing.get('source_ref') or '').startswith('RDV:') else None
    detail_url = next((link.get('href') for link in row['links'] if '/planning/index/detail/id/' in (link.get('href') or '')), '')
    return {
        'officialEventId': event_id, 'legacySourceRef': legacy_ref,
        'clientOfficialUid': int(client_uid.group(1)) if client_uid else None,
        'service': cells[3], 'employee': cells[4], 'date': date_iso(cells[0]),
        'startTime': start, 'endTime': end, 'status': cells[9], 'room': cells[7],
        'comment': '' if cells[5] == '-' else cells[5],
        'sessionIndex': None if not count or count.group(1).lower() == 'nc' else int(count.group(1)),
        'sessionTotal': int(count.group(2)) if count else None,
        'invoiceOfficialUid': int(invoice_uid.group(1)) if invoice_uid else None,
        'invoiceNumber': invoice_number.group(1) if invoice_number else None,
        'officialPayload': {
            'billingState': '', 'subscriptionId': None,
            'activityId': int(activity_id.group(1)) if activity_id else None,
            'voucherNumber': cells[6], 'sessionsLabel': re.sub(r'Facture\s*n°\s*\S+', '', cells[8]).strip(),
            'dateLabel': cells[0], 'timeLabel': cells[1], 'detailUrl': detail_url,
            'invoiceUrl': (invoice_link or {}).get('href'), 'rowClass': row.get('rowClass') or [], 'rawCells': cells,
        },
    }


def comparable(item, client_uid_by_id=None, expected=False):
    if expected:
        return {
            'clientOfficialUid': item['clientOfficialUid'], 'service': norm(item['service']), 'employee': item['employee'],
            'startsAt': item['date'] + ' ' + item['startTime'], 'endsAt': item['date'] + ' ' + item['endTime'],
            'status': item['status'], 'room': item['room'], 'comment': item['comment'],
            'sessionIndex': item['sessionIndex'], 'sessionTotal': item['sessionTotal'],
            'invoiceOfficialUid': item['invoiceOfficialUid'], 'invoiceNumber': item['invoiceNumber'],
        }
    notes = str(item.get('notes') or '')
    comment = str(item.get('comment') or '').strip() if item.get('comment') is not None else ''
    if not comment and notes.startswith('[CRM_META]'):
        lines = notes.split('\n')[1:]
        if lines and re.match(r'^Séance (?:nc|\d+)/\d*$', lines[-1], re.I):
            lines.pop()
        comment = '\n'.join(lines).strip()
    return {
        'clientOfficialUid': client_uid_by_id.get(int(item.get('client_id') or 0)),
        'service': norm(item.get('service_name')), 'employee': item.get('employee_name') or '',
        'startsAt': str(item.get('starts_at') or '')[:16], 'endsAt': str(item.get('ends_at') or '')[:16],
        'status': item.get('status') or '', 'room': item.get('room') or '', 'comment': comment,
        'sessionIndex': item.get('session_index'), 'sessionTotal': item.get('session_total'),
        'invoiceOfficialUid': int(item.get('official_invoice_uid') or 0) or None,
        'invoiceNumber': item.get('invoice_number'),
    }


def main():
    headers = dev_login()
    before = json.loads((OUT / 'dev-before.json').read_text(encoding='utf-8'))
    dev_appointments = before['appointments']
    dev_by_event = {int(row['official_event_id']): row for row in dev_appointments if row.get('official_event_id') is not None}
    clients = []
    offset = 0
    while True:
        response = requests.get(DEV + f'/api/business/clients?limit=100&offset={offset}', headers=headers, timeout=60)
        response.raise_for_status()
        batch = response.json().get('items', [])
        clients.extend(batch)
        if len(batch) < 100:
            break
        offset += 100
    client_uid_by_id = {int(row['id']): int(row['official_uid']) for row in clients if row.get('official_uid') is not None}
    official_rows = json.loads((OUT / 'official-planning-target.json').read_text(encoding='utf-8'))['rows']
    expected = [parse_official(row, dev_by_event) for row in official_rows]
    expected_by_event = {row['officialEventId']: row for row in expected}
    report = {'officialCount': len(expected), 'devCount': len(dev_appointments), 'missing': [], 'different': [], 'same': [], 'localOnly': [], 'invoiceOfficialUids': sorted({row['invoiceOfficialUid'] for row in expected if row['invoiceOfficialUid']})}
    for event_id, item in expected_by_event.items():
        actual = dev_by_event.get(event_id)
        if not actual:
            report['missing'].append(event_id)
            continue
        differences = []
        left, right = comparable(item, expected=True), comparable(actual, client_uid_by_id)
        for key, value in left.items():
            if right.get(key) != value:
                differences.append({'field': key, 'official': value, 'dev': right.get(key)})
        if differences:
            report['different'].append({'officialEventId': event_id, 'differences': differences})
        else:
            report['same'].append(event_id)
    report['localOnly'] = [int(row['official_event_id']) for row in dev_appointments if row.get('official_event_id') is not None and int(row['official_event_id']) not in expected_by_event]
    (OUT / 'sync-appointments.json').write_text(json.dumps({'count': len(expected), 'appointments': expected}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'dev-clients-before.json').write_text(json.dumps({'count': len(clients), 'clients': clients}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'comparison-before.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
