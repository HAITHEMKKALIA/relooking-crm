import argparse
import json
import os
from pathlib import Path

import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
OUT = Path(__file__).resolve().parent / 'official-clients'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('kind', choices=('clients', 'appointments'))
    parser.add_argument('--batch-size', type=int)
    parser.add_argument('--reconciliation', action='store_true')
    args = parser.parse_args()
    is_clients = args.kind == 'clients'
    if args.reconciliation and not is_clients:
        raise ValueError('La réconciliation est réservée aux clients')
    source_name = 'sync-client-reconciliation.json' if args.reconciliation else ('sync-clients.json' if is_clients else 'sync-appointments.json')
    item_key = 'clients' if is_clients else 'appointments'
    endpoint = '/api/business/clients/official-sync' if is_clients else '/api/business/appointments/official-sync'
    batch_size = args.batch_size or (20 if is_clients else 40)
    if batch_size < 1 or batch_size > 100:
        raise ValueError('La taille de lot doit être comprise entre 1 et 100')

    source = json.loads((OUT / source_name).read_text(encoding='utf-8'))
    items = source[item_key]
    expected_count = int(source['count'])
    if len(items) != expected_count or (is_clients and not args.reconciliation and expected_count != 1060):
        raise RuntimeError('Le payload final est incomplet')
    if not (OUT / 'client-sync-test-report.json').exists():
        raise RuntimeError('Le test synthétique du backend doit réussir avant l’import réel')
    test_report = json.loads((OUT / 'client-sync-test-report.json').read_text(encoding='utf-8'))
    if not test_report.get('cleaned') or not test_report.get('cashReturnedToBaseline') or test_report.get('error') or test_report.get('cleanupError'):
        raise RuntimeError('Le dernier test synthétique n’est pas validé')
    if not any(step.get('name') == 'stable_client_pagination_verified' for step in test_report.get('steps', [])):
        raise RuntimeError('La pagination stable des homonymes n’a pas été validée sur le backend publié')

    auth = requests.post(BASE + '/api/auth/login', json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']}, timeout=30)
    auth.raise_for_status()
    token = auth.json().get('token')
    if not token:
        raise RuntimeError('Jeton administrateur absent')
    headers = {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}
    cash_before_response = requests.get(BASE + '/api/business/cash/summary', headers=headers, timeout=60)
    cash_before_response.raise_for_status()
    cash_before = cash_before_response.json()

    batches = [items[index:index + batch_size] for index in range(0, len(items), batch_size)]
    result_kind = 'clients-reconciliation' if args.reconciliation else args.kind
    results = []
    for index, batch in enumerate(batches, 1):
        final = not args.reconciliation and index == len(batches)
        response = requests.post(BASE + endpoint, headers=headers, json={
            'items': batch, 'finalize': final, 'expectedCount': expected_count
        }, timeout=300)
        try:
            payload = response.json()
        except Exception:
            payload = {'text': response.text[:2000]}
        result = {'batch': index, 'count': len(batch), 'status': response.status_code, 'response': payload}
        results.append(result)
        print(json.dumps(result, ensure_ascii=False), flush=True)
        (OUT / f'import-{result_kind}-results.json').write_text(json.dumps({
            'kind': result_kind, 'sentThroughBatch': index, 'batchCount': len(batches),
            'itemsSent': sum(row['count'] for row in results), 'expectedCount': expected_count,
            'batches': results, 'cashBefore': cash_before
        }, ensure_ascii=False, indent=2), encoding='utf-8')
        response.raise_for_status()

    cash_after_response = requests.get(BASE + '/api/business/cash/summary', headers=headers, timeout=60)
    cash_after_response.raise_for_status()
    cash_after = cash_after_response.json()
    unchanged = cash_before == cash_after
    report = {
        'kind': result_kind, 'itemsSent': len(items), 'batchCount': len(batches), 'batches': results,
        'cashUnchanged': unchanged, 'cashBefore': cash_before, 'cashAfter': cash_after
    }
    (OUT / f'import-{result_kind}-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'kind': result_kind, 'done': len(items), 'cashUnchanged': unchanged}, ensure_ascii=False), flush=True)
    if not unchanged:
        raise RuntimeError('La trésorerie a changé pendant l’import officiel')


if __name__ == '__main__':
    main()
