import json
import os
from pathlib import Path

import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'official-update-20261225'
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
TARGET_UIDS = {1167, 1168, 1169}

review = json.loads((OUT / 'duplicate-4210006-review.json').read_text(encoding='utf-8'))
if not review.get('orphanConfirmed'):
    raise RuntimeError('Le contrôle préalable ne confirme pas une fiche orpheline')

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


cash_before = get('/api/business/cash/summary', 60)
detail_response = session.get(BASE + f'/api/business/clients/{TARGET_ID}', timeout=30)
detail_response.raise_for_status()
detail = detail_response.json()
client = detail.get('client', detail)
identity = {key: client.get(key) for key in EXPECTED}
if identity != EXPECTED:
    raise RuntimeError(f'Identité différente, suppression annulée : {identity!r}')
history = get(f'/api/business/clients/{TARGET_ID}/history', 90)
if history.get('appointments') or history.get('invoices'):
    raise RuntimeError('La fiche a reçu une référence depuis le contrôle, suppression annulée')

delete_response = session.delete(BASE + f'/api/business/clients/{TARGET_ID}', timeout=30)
try:
    delete_body = delete_response.json()
except Exception:
    delete_body = {'text': delete_response.text[:1000]}
if delete_response.status_code != 200 or delete_body.get('ok') is not True:
    raise RuntimeError(f'Suppression refusée : HTTP {delete_response.status_code} {delete_body!r}')

after_delete = session.get(BASE + f'/api/business/clients/{TARGET_ID}', timeout=30)
clients = []
for offset in range(0, 5000, 100):
    batch = get(f'/api/business/clients?limit=100&offset={offset}', 90).get('items', [])
    clients.extend(batch)
    if len(batch) < 100:
        break
invoices = get('/api/business/invoices?full=1', 180).get('items', [])
appointments = get('/api/business/appointments?from=2026-12-25&to=2026-12-25', 120).get('items', [])
cash_after = get('/api/business/cash/summary', 60)
uid_counts = {uid: sum(int(row.get('official_uid') or 0) == uid for row in clients) for uid in sorted(TARGET_UIDS)}
report = {
    'deleted': {'id': TARGET_ID, 'last_name': 'ABED', 'first_name': 'ELHAK Maryem'},
    'deleteStatus': delete_response.status_code,
    'readAfterDeleteStatus': after_delete.status_code,
    'clientCountAfter': len(clients),
    'targetOfficialUidCounts': uid_counts,
    'appointmentsOn20261225': len(appointments),
    'cashBefore': cash_before,
    'cashAfter': cash_after,
    'cashUnchanged': cash_before == cash_after == review['cashSummary'],
}
report['verified'] = (
    after_delete.status_code == 404
    and len(clients) == 1063
    and all(count == 1 for count in uid_counts.values())
    and len(appointments) == 9
    and report['cashUnchanged']
)
(OUT / 'duplicate-4210006-cleanup.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
(OUT / 'dev-after.json').write_text(json.dumps({'clients': clients, 'invoices': invoices, 'appointments': appointments}, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(report, ensure_ascii=False, indent=2))
if not report['verified']:
    raise RuntimeError('La vérification après suppression est incomplète')
