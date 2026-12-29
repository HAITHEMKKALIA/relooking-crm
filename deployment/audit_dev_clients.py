import collections
import json
import os
import re
import sys
from pathlib import Path

import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
OUT = Path(__file__).resolve().parent / 'official-clients'
OUT.mkdir(exist_ok=True)

def norm(value):
    return re.sub(r'\s+', ' ', str(value or '').strip().lower())

auth = requests.post(BASE + '/api/auth/login', json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']}, timeout=30)
auth.raise_for_status()
token = auth.json().get('token')
if not token:
    raise RuntimeError('Jeton administrateur absent')
headers = {'Authorization': 'Bearer ' + token}

clients = []
for offset in range(0, 5000, 100):
    response = requests.get(BASE + f'/api/business/clients?limit=100&offset={offset}', headers=headers, timeout=60)
    response.raise_for_status()
    items = response.json().get('items', [])
    clients.extend(items)
    if len(items) < 100:
        break
appointments_response = requests.get(BASE + '/api/business/appointments', headers=headers, timeout=180)
appointments_response.raise_for_status()
appointments = appointments_response.json().get('items', [])
invoices_response = requests.get(BASE + '/api/business/invoices?full=1', headers=headers, timeout=180)
invoices_response.raise_for_status()
invoices = invoices_response.json().get('items', [])
cash_response = requests.get(BASE + '/api/business/cash/summary', headers=headers, timeout=60)
cash_response.raise_for_status()
cash = cash_response.json()

name_groups = collections.defaultdict(list)
for client in clients:
    name_groups[(norm(client.get('last_name')), norm(client.get('first_name')))].append(client['id'])
duplicates = [{'lastName': key[0], 'firstName': key[1], 'ids': ids} for key, ids in name_groups.items() if len(ids) > 1]
abess = [client for client in clients if norm(client.get('last_name')) == 'abess']
abess_history = []
for client in abess:
    response = requests.get(BASE + f"/api/business/clients/{client['id']}/history", headers=headers, timeout=90)
    response.raise_for_status()
    abess_history.append(response.json())

source_prefixes = collections.Counter(str(row.get('source_ref') or '').split(':')[0] or '(null)' for row in clients)
appointment_prefixes = collections.Counter(str(row.get('source_ref') or '').split(':')[0] or '(null)' for row in appointments)
invoice_prefixes = collections.Counter(str(row.get('source_ref') or '').split(':')[0] or '(null)' for row in invoices)
client_ids = {int(client['id']) for client in clients}
summary = {
    'clientCount': len(clients),
    'appointmentCount': len(appointments),
    'invoiceCount': len(invoices),
    'duplicateNameGroups': len(duplicates),
    'clientsWithoutSourceRef': sum(not row.get('source_ref') for row in clients),
    'clientSourcePrefixes': source_prefixes,
    'appointmentSourcePrefixes': appointment_prefixes,
    'invoiceSourcePrefixes': invoice_prefixes,
    'appointmentsLinkedToActiveClient': sum(int(row['client_id']) in client_ids for row in appointments if row.get('client_id') is not None),
    'appointmentsWithoutClient': sum(row.get('client_id') is None for row in appointments),
    'invoicesLinkedToActiveClient': sum(int(row['client_id']) in client_ids for row in invoices if row.get('client_id') is not None),
    'invoicesWithoutClient': sum(row.get('client_id') is None for row in invoices),
    'abess': abess,
    'abessHistoryCounts': [{'id': h['client']['id'], 'appointments': len(h.get('appointments', [])), 'invoices': len(h.get('invoices', []))} for h in abess_history],
    'cashSummary': cash,
}
output_name = sys.argv[1] if len(sys.argv) > 1 else 'dev-before.json'
if Path(output_name).name != output_name or not output_name.endswith('.json'):
    raise ValueError('Le rapport doit être un nom de fichier .json sans dossier')
(OUT / output_name).write_text(json.dumps({'summary': summary, 'clients': clients, 'appointments': appointments, 'invoices': invoices, 'abessHistory': abess_history, 'duplicateNameGroups': duplicates}, ensure_ascii=False, indent=2, default=str), encoding='utf-8')
print(json.dumps(summary, ensure_ascii=False, indent=2, default=str))
