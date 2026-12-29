import json
import os
from pathlib import Path
import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
OUT = Path(__file__).resolve().parent / 'requested-clients-removal-report.json'
TARGETS = [
    {'id': 90001, 'last_name': 'ARCHIVE', 'first_name': 'KHADHRAOUI Archive sirine'},
    {'id': 90002, 'last_name': 'ARCHIVE', 'first_name': 'ELLOMI Archive faiza'},
    {'id': 90003, 'last_name': 'ARCHIVE', 'first_name': 'DENGUIZLI Archive mariem'},
    {'id': 90004, 'last_name': 'ARCHIVE', 'first_name': 'ABDENNOUR Archive cyrine'},
    {'id': 90005, 'last_name': 'ARCHIVE', 'first_name': 'BOUSLEHI Archive fatma'},
    {'id': 90006, 'last_name': 'BARHOUMI', 'first_name': 'BILEL Bilel'},
    {'id': 90007, 'last_name': 'ARCHIVE', 'first_name': 'ARCHIVE LAMBOUBA Archive archive zohra'},
]
PRESERVE = [322, 662, 135]

session = requests.Session()
login = session.post(
    BASE + '/api/auth/login',
    json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']},
    timeout=30,
)
login.raise_for_status()
token = login.json().get('token')
if not token:
    raise RuntimeError('Jeton de session absent')
session.headers.update({'Authorization': 'Bearer ' + token})

before = []
for target in TARGETS:
    response = session.get(BASE + f"/api/business/clients/{target['id']}", timeout=30)
    response.raise_for_status()
    row = response.json()
    actual = {'id': row.get('id'), 'last_name': row.get('last_name'), 'first_name': row.get('first_name')}
    if actual != target:
        raise RuntimeError(f"Contrôle d'identité impossible pour {target['id']} : {actual!r}")
    before.append(row)

report = {'deleted': [], 'preserved': [], 'verification': []}
for target, row in zip(TARGETS, before):
    response = session.delete(BASE + f"/api/business/clients/{target['id']}", timeout=30)
    if response.status_code != 200 or response.json().get('ok') is not True:
        raise RuntimeError(f"Suppression refusée pour {target['id']} : HTTP {response.status_code} {response.text}")
    report['deleted'].append({'id': target['id'], 'last_name': target['last_name'], 'first_name': target['first_name']})
    print(f"Supprimée : {target['id']} — {target['last_name']} {target['first_name']}")

for target in TARGETS:
    response = session.get(BASE + f"/api/business/clients/{target['id']}", timeout=30)
    report['verification'].append({'id': target['id'], 'status': response.status_code})
    if response.status_code != 404:
        raise RuntimeError(f"La fiche {target['id']} est toujours active : HTTP {response.status_code}")

for client_id in PRESERVE:
    response = session.get(BASE + f'/api/business/clients/{client_id}', timeout=30)
    response.raise_for_status()
    row = response.json()
    preserved = {key: row.get(key) for key in ('id', 'last_name', 'first_name', 'active')}
    report['preserved'].append(preserved)
    if preserved['active'] != 1:
        raise RuntimeError(f'La fiche d’origine {client_id} a été modifiée')

OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({'deletedCount': len(report['deleted']), 'preserved': report['preserved'], 'report': str(OUT)}, ensure_ascii=False))
