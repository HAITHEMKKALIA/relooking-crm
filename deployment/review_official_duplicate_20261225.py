import json
import os
from pathlib import Path

import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
OUT = Path(__file__).resolve().parent / 'official-update-20261225'
TARGET_ID = 4210006
EXPECTED = {
    'id': TARGET_ID,
    'official_uid': None,
    'source_ref': None,
    'last_name': 'ABED',
    'first_name': 'ELHAK Maryem',
    'phone': None,
    'mobile': None,
    'created_at': '2026-12-25 20:55:16',
}

session = requests.Session()
auth = session.post(
    BASE + '/api/auth/login',
    json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']},
    timeout=30,
)
auth.raise_for_status()
token = auth.json().get('token')
if not token:
    raise RuntimeError('Jeton administrateur absent')
session.headers.update({'Authorization': 'Bearer ' + token})


def get(path, timeout=120):
    response = session.get(BASE + path, timeout=timeout)
    response.raise_for_status()
    return response.json()


detail = get(f'/api/business/clients/{TARGET_ID}', 30)
client = detail.get('client', detail)
identity = {key: client.get(key) for key in EXPECTED}
history = get(f'/api/business/clients/{TARGET_ID}/history', 90)
invoices = get('/api/business/invoices?full=1', 180).get('items', [])
appointments = get('/api/business/appointments', 240).get('items', [])
linked_invoices = [row for row in invoices if row.get('client_id') is not None and int(row['client_id']) == TARGET_ID]
linked_appointments = [row for row in appointments if row.get('client_id') is not None and int(row['client_id']) == TARGET_ID]
history_appointments = history.get('appointments', [])
history_invoices = history.get('invoices', [])
report = {
    'targetId': TARGET_ID,
    'identity': identity,
    'identityMatches': identity == EXPECTED,
    'detailKeys': sorted(detail.keys()),
    'historyKeys': sorted(history.keys()),
    'historyAppointmentCount': len(history_appointments),
    'historyInvoiceCount': len(history_invoices),
    'linkedInvoiceIds': [row.get('id') for row in linked_invoices],
    'linkedAppointmentIds': [row.get('id') for row in linked_appointments],
    'cashSummary': get('/api/business/cash/summary', 60),
    'orphanConfirmed': identity == EXPECTED and not history_appointments and not history_invoices and not linked_invoices and not linked_appointments,
    'detail': detail,
    'history': history,
}
(OUT / 'duplicate-4210006-review.json').write_text(json.dumps(report, ensure_ascii=False, indent=2, default=str), encoding='utf-8')
print(json.dumps({key: value for key, value in report.items() if key not in ('detail', 'history')}, ensure_ascii=False, indent=2, default=str))
