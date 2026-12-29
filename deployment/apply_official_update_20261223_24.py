import json
import os
from pathlib import Path

import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
OUT = Path(__file__).resolve().parent / 'official-update-20261223-24'
APPOINTMENT_IDS = {13902, 13941}
INVOICE_IDS = {905, 907, 912}

login = requests.post(BASE + '/api/auth/login', json={
    'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']
}, timeout=30)
login.raise_for_status()
token = login.json().get('token')
if not token:
    raise RuntimeError('Jeton administrateur absent')
headers = {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}

cash_before_response = requests.get(BASE + '/api/business/cash/summary', headers=headers, timeout=60)
cash_before_response.raise_for_status()
cash_before = cash_before_response.json()

appointments_source = json.loads((OUT / 'sync-appointments.json').read_text(encoding='utf-8'))['appointments']
appointments = [item for item in appointments_source if int(item['officialEventId']) in APPOINTMENT_IDS]
if {int(item['officialEventId']) for item in appointments} != APPOINTMENT_IDS:
    raise RuntimeError('Payload rendez-vous incomplet')
invoices_source = json.loads((OUT / 'normalized-invoices-update.json').read_text(encoding='utf-8'))['invoices']
invoices = [item for item in invoices_source if int(item['officialUid']) in INVOICE_IDS]
if {int(item['officialUid']) for item in invoices} != INVOICE_IDS:
    raise RuntimeError('Payload factures incomplet')

report = {'appointmentIds': sorted(APPOINTMENT_IDS), 'invoiceIds': sorted(INVOICE_IDS), 'cashBefore': cash_before, 'responses': {}}
response = requests.post(BASE + '/api/business/invoices/official-sync', headers=headers, json={
    'items': invoices, 'finalize': False, 'expectedCount': 869
}, timeout=180)
report['responses']['invoices'] = {'status': response.status_code, 'payload': response.json()}
print(json.dumps(report['responses']['invoices'], ensure_ascii=False), flush=True)
response.raise_for_status()

response = requests.post(BASE + '/api/business/appointments/official-sync', headers=headers, json={
    'items': appointments, 'finalize': False, 'expectedCount': None
}, timeout=180)
report['responses']['appointments'] = {'status': response.status_code, 'payload': response.json()}
print(json.dumps(report['responses']['appointments'], ensure_ascii=False), flush=True)
response.raise_for_status()

cash_after_response = requests.get(BASE + '/api/business/cash/summary', headers=headers, timeout=60)
cash_after_response.raise_for_status()
cash_after = cash_after_response.json()
report['cashAfter'] = cash_after
report['cashUnchanged'] = cash_before == cash_after

invoices_after = requests.get(BASE + '/api/business/invoices?full=1', headers=headers, timeout=120)
invoices_after.raise_for_status()
appointments_after = requests.get(BASE + '/api/business/appointments?from=2026-12-23&to=2026-12-24', headers=headers, timeout=120)
appointments_after.raise_for_status()
(OUT / 'dev-after.json').write_text(json.dumps({'invoices': invoices_after.json().get('items', []), 'appointments': appointments_after.json().get('items', [])}, ensure_ascii=False, indent=2), encoding='utf-8')
(OUT / 'apply-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({'updatedAppointments': len(appointments), 'updatedInvoices': len(invoices), 'cashUnchanged': report['cashUnchanged']}, ensure_ascii=False), flush=True)
if not report['cashUnchanged']:
    raise RuntimeError('La trésorerie a changé pendant la synchronisation')
