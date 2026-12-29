import json
import os
from pathlib import Path
import requests

base = 'https://3oldpput6j5ns.kimi.place'
out = Path(__file__).resolve().parent / 'official-invoices'
auth = requests.post(base + '/api/auth/login', json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']}, timeout=30)
print('loginStatus', auth.status_code)
auth.raise_for_status()
payload = auth.json()
if not payload.get('token'):
    raise RuntimeError(payload)
print('user', json.dumps(payload.get('user'), ensure_ascii=False))
headers = {'Authorization': 'Bearer ' + payload['token']}
response = requests.get(base + '/api/business/invoices?full=1', headers=headers, timeout=90)
print('invoicesStatus', response.status_code)
response.raise_for_status()
data = response.json()
(out / 'dev-invoices-v12-before.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
items = data.get('items', [])
invoice = next((item for item in items if str(item.get('invoice_number')) == '882'), None)
print(json.dumps({'count': len(items), 'invoice882': invoice}, ensure_ascii=False, indent=2))
