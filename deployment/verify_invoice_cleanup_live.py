import json
import os
from pathlib import Path
import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
report_path = Path(__file__).resolve().parent / 'official-invoices' / 'invoice-crud-test-report.json'
report = json.loads(report_path.read_text(encoding='utf-8'))
marker = report['marker']
session = requests.Session()
auth = session.post(BASE + '/api/auth/login', json={
    'login': os.environ['RELOOKING_LOGIN'],
    'password': os.environ['RELOOKING_PASSWORD'],
}, timeout=30)
auth.raise_for_status()
session.headers['Authorization'] = 'Bearer ' + auth.json()['token']

clients = []
for offset in range(0, 2000, 100):
    response = session.get(BASE + '/api/business/clients', params={'limit': 100, 'offset': offset}, timeout=120)
    response.raise_for_status()
    batch = response.json().get('items', [])
    clients.extend(batch)
    if len(batch) < 100:
        break

invoices_response = session.get(BASE + '/api/business/invoices', params={'full': 1}, timeout=120)
invoices_response.raise_for_status()
invoices = invoices_response.json().get('items', [])
movements_response = session.get(BASE + '/api/business/cash/movements', params={'q': marker, 'includeVoided': 1, 'limit': 200}, timeout=120)
movements_response.raise_for_status()
movements = movements_response.json().get('items', [])

client_tests = [c for c in clients if (
    marker.lower() in json.dumps(c, ensure_ascii=False).lower()
    or (str(c.get('last_name') or '').strip().upper() == 'TEST' and str(c.get('first_name') or '').strip().upper() == 'FACTURE')
)]
invoice_tests = [i for i in invoices if marker.lower() in json.dumps(i, ensure_ascii=False).lower()]
result = {
    'marker': marker,
    'activeClients': len(clients),
    'residualTestClients': [c.get('id') for c in client_tests],
    'residualTestInvoices': [i.get('id') for i in invoice_tests],
    'voidedMovementsRetainedForAudit': len(movements),
    'activeTestMovements': len([m for m in movements if not m.get('voidedAt')]),
    'invoiceCleanupVerified': report.get('cleaned') is True,
    'cashReturnedToBaseline': report.get('cashReturnedToBaseline') is True,
}
result['ok'] = (
    len(clients) == 1067
    and not result['residualTestClients']
    and not result['residualTestInvoices']
    and result['activeTestMovements'] == 0
    and result['invoiceCleanupVerified']
    and result['cashReturnedToBaseline']
)
output = report_path.with_name('invoice-cleanup-verification.json')
output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(result, ensure_ascii=False))
raise SystemExit(0 if result['ok'] else 1)
