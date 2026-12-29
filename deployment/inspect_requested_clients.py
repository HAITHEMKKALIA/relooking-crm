import json
import os
from pathlib import Path
import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
TERMS = ['ABDENNOUR', 'LAMBOUBA', 'BOUSLEHI', 'DENGUIZLI', 'ELLOMI', 'KHADHRAOUI', 'BARHOUMI']
OUT = Path(__file__).resolve().parent / 'requested-clients-identification.json'

login = requests.post(
    BASE + '/api/auth/login',
    json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']},
    timeout=30,
)
login.raise_for_status()
token = login.json().get('token')
if not token:
    raise RuntimeError('Jeton de session absent')
headers = {'Authorization': 'Bearer ' + token}
report = {}
for term in TERMS:
    response = requests.get(BASE + '/api/business/clients', params={'q': term, 'limit': 100, 'offset': 0}, headers=headers, timeout=30)
    response.raise_for_status()
    rows = response.json().get('items', [])
    report[term] = [
        {key: row.get(key) for key in ('id', 'source_ref', 'kind', 'civility', 'last_name', 'first_name', 'phone', 'email', 'active')}
        for row in rows
    ]
    print('\n' + term + ' : ' + str(len(rows)) + ' fiche(s)')
    for row in report[term]:
        print(json.dumps(row, ensure_ascii=False))
OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
print('\nRapport : ' + str(OUT))
