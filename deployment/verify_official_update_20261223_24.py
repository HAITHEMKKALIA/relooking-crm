import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'official-update-20261223-24'


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


compare = load_module('update_compare', ROOT / 'compare_official_update_20261223_24.py')
prepare = load_module('invoice_prepare', ROOT / 'prepare_official_invoice_update_20261223_24.py')
after = json.loads((OUT / 'dev-after.json').read_text(encoding='utf-8'))
clients = json.loads((OUT / 'dev-clients-before.json').read_text(encoding='utf-8'))['clients']
client_uid_by_id = {int(row['id']): int(row['official_uid']) for row in clients if row.get('official_uid') is not None}
appointments = after['appointments']
appointment_by_event = {int(row['official_event_id']): row for row in appointments if row.get('official_event_id') is not None}
expected_appointments = json.loads((OUT / 'sync-appointments.json').read_text(encoding='utf-8'))['appointments']
report = {'appointments': {'officialCount': len(expected_appointments), 'devCount': len(appointments), 'same': [], 'different': [], 'missing': [], 'localOnlyPreserved': False}, 'invoices': {'same': [], 'different': [], 'missing': []}}

for expected in expected_appointments:
    event_id = int(expected['officialEventId'])
    actual = appointment_by_event.get(event_id)
    if not actual:
        report['appointments']['missing'].append(event_id)
        continue
    left = compare.comparable(expected, expected=True)
    right = compare.comparable(actual, client_uid_by_id)
    differences = [{'field': key, 'official': value, 'dev': right.get(key)} for key, value in left.items() if right.get(key) != value]
    if differences:
        report['appointments']['different'].append({'officialEventId': event_id, 'differences': differences})
    else:
        report['appointments']['same'].append(event_id)
report['appointments']['localOnlyPreserved'] = 13939 in appointment_by_event

expected_invoices = json.loads((OUT / 'normalized-invoices-update.json').read_text(encoding='utf-8'))['invoices']
invoice_by_uid = {int(row.get('official_uid') or 0): row for row in after['invoices']}
for expected in expected_invoices:
    uid = int(expected['officialUid'])
    actual = invoice_by_uid.get(uid)
    if not actual:
        report['invoices']['missing'].append(uid)
        continue
    found = prepare.differences(prepare.expected_invoice(expected), prepare.actual_invoice(actual))
    meaningful = [difference for difference in found if not re.match(r'payments\[\d+\]\.(label|paidAtLabel)$', difference['path'])]
    if meaningful:
        report['invoices']['different'].append({'officialUid': uid, 'number': expected['number'], 'differences': meaningful})
    else:
        report['invoices']['same'].append(uid)

apply_results = json.loads((OUT / 'apply-results.json').read_text(encoding='utf-8'))
report['cashUnchanged'] = bool(apply_results.get('cashUnchanged'))
report['ok'] = (
    len(report['appointments']['same']) == 13 and not report['appointments']['missing'] and not report['appointments']['different']
    and report['appointments']['localOnlyPreserved'] and len(report['invoices']['same']) == 11
    and not report['invoices']['missing'] and not report['invoices']['different'] and report['cashUnchanged']
)
(OUT / 'verification-after.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(report, ensure_ascii=False, indent=2))
if not report['ok']:
    raise SystemExit(1)
