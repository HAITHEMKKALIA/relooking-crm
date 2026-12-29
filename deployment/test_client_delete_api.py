import datetime as dt
import json
import os
from pathlib import Path

import requests

BASE = os.environ.get('RELOOKING_API_BASE', 'https://3oldpput6j5ns.kimi.place').rstrip('/')
MARKER = 'TEST-CLIENT-SYNC-DELETE-' + dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
OFFICIAL_UID = int('95' + dt.datetime.now().strftime('%H%M%S%f')[:12])
REPORT = {'marker': MARKER, 'steps': [], 'cleaned': False}
session = requests.Session()
client_id = None


def call(method, path, expected=(200,), **kwargs):
    response = session.request(method, BASE + path, timeout=60, **kwargs)
    expected = (expected,) if isinstance(expected, int) else expected
    if response.status_code not in expected:
        raise RuntimeError(f'{method} {path}: HTTP {response.status_code} — {response.text[:500]}')
    return response.json() if response.text else {}


def active_client():
    for offset in range(0, 5000, 100):
        data = call('GET', f'/api/business/clients?limit=100&offset={offset}')
        items = data.get('items', [])
        found = next((row for row in items if row.get('last_name') == MARKER), None)
        if found:
            return found
        if len(items) < 100:
            return None
    raise RuntimeError('Pagination client incomplète')


try:
    auth = call('POST', '/api/auth/login', json={
        'login': os.environ['RELOOKING_LOGIN'],
        'password': os.environ['RELOOKING_PASSWORD'],
    })
    token = auth.get('token')
    if not token:
        raise RuntimeError('Jeton administrateur absent')
    session.headers['Authorization'] = 'Bearer ' + token
    user = auth.get('user', {})
    REPORT['steps'].append({'authentication': True, 'role': user.get('role')})
    if user.get('role') != 'admin':
        raise RuntimeError('Le compte de test doit être administrateur')

    created = call('POST', '/api/business/clients/official-sync', expected=201, json={
        'items': [{
            'officialUid': OFFICIAL_UID,
            'kind': 'Client', 'civility': 'Mme', 'lastName': MARKER, 'firstName': 'Synthétique',
            'phone': '00000000', 'mobile': '00000000', 'origin': {'label': 'Test'},
            'city': 'Tunis', 'country': 'TUNISIE', 'comments': MARKER,
            'smsAccepted': False, 'newsletterAccepted': False,
            'exchanges': [], 'followup': {}, 'statistics': {'items': []}, 'invoiceOfficialUids': [],
        }],
        'finalize': False,
        'expectedCount': None,
    })
    REPORT['steps'].append({'created': created})
    client = active_client()
    if not client:
        raise RuntimeError('Client synthétique absent après création')
    client_id = client['id']

    deleted = call('DELETE', f'/api/business/clients/{client_id}')
    if deleted.get('ok') is not True:
        raise RuntimeError('La suppression API n’a pas confirmé son succès')
    REPORT['steps'].append({'deleteApi': True, 'id': client_id})

    detail = session.get(BASE + f'/api/business/clients/{client_id}', timeout=60)
    if detail.status_code != 404:
        raise RuntimeError(f'La fiche reste accessible après suppression : HTTP {detail.status_code}')
    if active_client() is not None:
        raise RuntimeError('La fiche reste dans la liste active après suppression')
    REPORT['steps'].append({'detailAfterDelete': 404, 'absentFromActiveList': True})
finally:
    try:
        if 'Authorization' in session.headers:
            cleanup = call('DELETE', '/api/business/test-data/' + MARKER)
            REPORT['steps'].append({'cleanup': cleanup})
            if active_client() is not None:
                raise RuntimeError('Le client synthétique existe encore après nettoyage')
            REPORT['cleaned'] = True
    except Exception as error:
        REPORT['cleanupError'] = str(error)

out = Path(__file__).resolve().parent / 'client-delete-api-report.json'
out.write_text(json.dumps(REPORT, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(REPORT, ensure_ascii=False, indent=2))
if not REPORT['cleaned'] or REPORT.get('cleanupError') or not any(step.get('absentFromActiveList') for step in REPORT['steps']):
    raise SystemExit(1)
