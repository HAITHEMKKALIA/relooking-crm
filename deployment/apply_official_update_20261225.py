import json
import os
from pathlib import Path

import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
OUT = Path(__file__).resolve().parent / 'official-update-20261225'


def main():
    comparison_clients = json.loads((OUT / 'client-comparison-before.json').read_text(encoding='utf-8'))
    comparison_appointments = json.loads((OUT / 'comparison-before.json').read_text(encoding='utf-8'))
    clients = json.loads((OUT / 'sync-clients.json').read_text(encoding='utf-8'))['clients']
    invoices = json.loads((OUT / 'normalized-invoices-update.json').read_text(encoding='utf-8'))['invoices']
    appointments = json.loads((OUT / 'sync-appointments.json').read_text(encoding='utf-8'))['appointments']
    expected_clients = {int(row['officialUid']) for row in comparison_clients['missingInDev']}
    expected_invoices = set(map(int, comparison_appointments['invoiceOfficialUids']))
    expected_appointments = {int(row['officialEventId']) for row in appointments}
    if {int(row['officialUid']) for row in clients} != expected_clients:
        raise RuntimeError('Payload clients différent de la liste manquante validée')
    if {int(row['officialUid']) for row in invoices} != expected_invoices:
        raise RuntimeError('Payload factures différent des factures liées au planning validé')
    official_planning = json.loads((OUT / 'official-planning-target.json').read_text(encoding='utf-8'))['rows']
    if {int(row['officialEventId']) for row in official_planning} != expected_appointments:
        raise RuntimeError('Payload rendez-vous différent du planning officiel validé')

    auth = requests.post(BASE + '/api/auth/login', json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']}, timeout=30)
    auth.raise_for_status()
    token = auth.json().get('token')
    if not token:
        raise RuntimeError('Jeton administrateur absent')
    headers = {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}
    cash_before_response = requests.get(BASE + '/api/business/cash/summary', headers=headers, timeout=60)
    cash_before_response.raise_for_status()
    cash_before = cash_before_response.json()
    report = {'clientUids': sorted(expected_clients), 'invoiceUids': sorted(expected_invoices), 'appointmentEventIds': sorted(expected_appointments), 'finalize': False, 'cashBefore': cash_before, 'responses': {}}

    client_seed = [{**row, 'invoiceOfficialUids': []} for row in clients]
    for name, endpoint, items in (
        ('clients', '/api/business/clients/official-sync', client_seed),
        ('invoices', '/api/business/invoices/official-sync', invoices),
        ('clientLinks', '/api/business/clients/official-sync', clients),
        ('appointments', '/api/business/appointments/official-sync', appointments),
    ):
        response = requests.post(BASE + endpoint, headers=headers, json={'items': items, 'finalize': False, 'expectedCount': None}, timeout=240)
        try:
            body = response.json()
        except Exception:
            body = {'text': response.text[:2000]}
        report['responses'][name] = {'status': response.status_code, 'payload': body}
        (OUT / 'apply-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({'step': name, 'status': response.status_code, 'response': body}, ensure_ascii=False), flush=True)
        response.raise_for_status()

    clients_after = []
    offset = 0
    while True:
        response = requests.get(BASE + f'/api/business/clients?limit=100&offset={offset}', headers=headers, timeout=90)
        response.raise_for_status()
        batch = response.json().get('items', [])
        clients_after.extend(batch)
        if len(batch) < 100:
            break
        offset += 100
    invoices_after_response = requests.get(BASE + '/api/business/invoices?full=1', headers=headers, timeout=120)
    invoices_after_response.raise_for_status()
    invoices_after = invoices_after_response.json().get('items', [])
    appointments_after_response = requests.get(BASE + '/api/business/appointments?from=2026-12-25&to=2026-12-25', headers=headers, timeout=120)
    appointments_after_response.raise_for_status()
    appointments_after = appointments_after_response.json().get('items', [])
    cash_after_response = requests.get(BASE + '/api/business/cash/summary', headers=headers, timeout=60)
    cash_after_response.raise_for_status()
    cash_after = cash_after_response.json()

    after_client_uids = {int(row['official_uid']) for row in clients_after if row.get('official_uid') is not None}
    after_invoice_uids = {int(row.get('official_uid') or 0) for row in invoices_after}
    after_event_ids = {int(row['official_event_id']) for row in appointments_after if row.get('official_event_id') is not None}
    report.update({
        'cashAfter': cash_after, 'cashUnchanged': cash_before == cash_after,
        'clientsAfter': len(clients_after), 'clientsPresent': sorted(expected_clients & after_client_uids),
        'newInvoicesPresent': sorted({951, 952} & after_invoice_uids),
        'appointmentsAfter': len(appointments_after), 'appointmentsPresent': sorted(expected_appointments & after_event_ids),
    })
    report['verified'] = (
        report['cashUnchanged'] and expected_clients <= after_client_uids and {951, 952} <= after_invoice_uids
        and expected_appointments <= after_event_ids and len(appointments_after) == len(expected_appointments)
    )
    (OUT / 'dev-after.json').write_text(json.dumps({'clients': clients_after, 'invoices': invoices_after, 'appointments': appointments_after}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'apply-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({key: report[key] for key in ('clientsAfter', 'clientsPresent', 'newInvoicesPresent', 'appointmentsAfter', 'cashUnchanged', 'verified')}, ensure_ascii=False, indent=2), flush=True)
    if not report['verified']:
        raise RuntimeError('Vérification après synchronisation incomplète')


if __name__ == '__main__':
    main()
