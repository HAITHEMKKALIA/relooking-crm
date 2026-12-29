import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'official-update-20261225'


def load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def norm(value):
    return re.sub(r'\s+', ' ', str(value or '').strip()).casefold()


compare = load_module('appointment_compare', 'compare_official_update_20261225.py')
invoice_prepare = load_module('invoice_compare', 'prepare_official_invoice_update_20261225.py')

before_clients = json.loads((OUT / 'dev-clients-before.json').read_text(encoding='utf-8'))['clients']
after = json.loads((OUT / 'dev-after.json').read_text(encoding='utf-8'))
after_clients = after['clients']
before_ids = {int(row['id']) for row in before_clients}
new_rows = [{key: row.get(key) for key in ('id', 'official_uid', 'source_ref', 'last_name', 'first_name', 'phone', 'mobile', 'created_at')} for row in after_clients if int(row['id']) not in before_ids]
client_uid_by_id = {int(row['id']): int(row['official_uid']) for row in after_clients if row.get('official_uid') is not None}

expected_appointments = json.loads((OUT / 'sync-appointments.json').read_text(encoding='utf-8'))['appointments']
actual_by_event = {int(row['official_event_id']): row for row in after['appointments'] if row.get('official_event_id') is not None}
appointment_report = {'same': [], 'different': [], 'missing': []}
for expected in expected_appointments:
    event_id = int(expected['officialEventId'])
    actual = actual_by_event.get(event_id)
    if not actual:
        appointment_report['missing'].append(event_id)
        continue
    differences = []
    left, right = compare.comparable(expected, expected=True), compare.comparable(actual, client_uid_by_id)
    for key, value in left.items():
        if right.get(key) != value:
            differences.append({'field': key, 'official': value, 'dev': right.get(key)})
    if differences:
        appointment_report['different'].append({'officialEventId': event_id, 'differences': differences})
    else:
        appointment_report['same'].append(event_id)

expected_invoices = json.loads((OUT / 'normalized-invoices-update.json').read_text(encoding='utf-8'))['invoices']
actual_invoice_by_uid = {int(row.get('official_uid') or 0): row for row in after['invoices']}
invoice_report = {'same': [], 'different': [], 'missing': []}
for expected in expected_invoices:
    uid = int(expected['officialUid'])
    actual = actual_invoice_by_uid.get(uid)
    if not actual:
        invoice_report['missing'].append(uid)
        continue
    differences = invoice_prepare.differences(invoice_prepare.expected_invoice(expected), invoice_prepare.actual_invoice(actual))
    if differences:
        invoice_report['different'].append({'officialUid': uid, 'number': expected['number'], 'differences': differences})
    else:
        invoice_report['same'].append(uid)

target_uids = {1167, 1168, 1169}
target_rows = [row for row in after_clients if row.get('official_uid') in target_uids]
identities = {row['official_uid']: [r for r in after_clients if norm(r.get('last_name')) == norm(row.get('last_name')) and norm(r.get('first_name')) == norm(row.get('first_name'))] for row in target_rows}
duplicate_targets = {str(uid): [{'id': row['id'], 'official_uid': row.get('official_uid'), 'source_ref': row.get('source_ref')} for row in rows] for uid, rows in identities.items() if len(rows) > 1}
apply_report = json.loads((OUT / 'apply-results.json').read_text(encoding='utf-8'))
report = {
    'newClientRows': new_rows, 'duplicateTargetIdentities': duplicate_targets,
    'appointments': appointment_report, 'invoices': invoice_report,
    'cashUnchanged': apply_report['cashUnchanged'],
    'verifiedWithoutDuplicateReview': not duplicate_targets and not appointment_report['missing'] and not appointment_report['different'] and not invoice_report['missing'] and not invoice_report['different'] and apply_report['cashUnchanged'],
}
(OUT / 'verification-after.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({'newClientRows': new_rows, 'duplicateTargetIdentities': duplicate_targets, 'appointmentSame': len(appointment_report['same']), 'appointmentDifferent': appointment_report['different'], 'invoiceSame': invoice_report['same'], 'invoiceDifferent': invoice_report['different'], 'invoiceMissing': invoice_report['missing'], 'cashUnchanged': report['cashUnchanged'], 'verifiedWithoutDuplicateReview': report['verifiedWithoutDuplicateReview']}, ensure_ascii=False, indent=2))
