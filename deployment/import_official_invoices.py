import argparse
import json
import os
from pathlib import Path
import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
OUT = Path(__file__).resolve().parent / 'official-invoices'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--only-882', action='store_true')
    args = parser.parse_args()
    auth = requests.post(BASE + '/api/auth/login', json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']}, timeout=30)
    auth.raise_for_status()
    token = auth.json().get('token')
    if not token:
        raise RuntimeError('Jeton administrateur absent')
    headers = {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}
    cash_before = requests.get(BASE + '/api/business/cash/summary', headers=headers, timeout=60)
    cash_before.raise_for_status()
    source = json.loads((OUT / 'normalized-invoices.json').read_text(encoding='utf-8'))
    invoices = source['invoices']
    if args.only_882:
        invoices = [next(item for item in invoices if item['number'] == '882')]
    batches = [invoices[index:index + 25] for index in range(0, len(invoices), 25)]
    results = []
    for index, batch in enumerate(batches, 1):
        final = not args.only_882 and index == len(batches)
        response = requests.post(BASE + '/api/business/invoices/official-sync', headers=headers, json={
            'items': batch,
            'finalize': final,
            'expectedCount': 869
        }, timeout=180)
        try:
            payload = response.json()
        except Exception:
            payload = {'text': response.text[:2000]}
        results.append({'batch': index, 'count': len(batch), 'status': response.status_code, 'response': payload})
        print(json.dumps(results[-1], ensure_ascii=False), flush=True)
        response.raise_for_status()
    cash_after = requests.get(BASE + '/api/business/cash/summary', headers=headers, timeout=60)
    cash_after.raise_for_status()
    unchanged = cash_before.json() == cash_after.json()
    suffix = '882' if args.only_882 else 'full'
    (OUT / f'import-results-{suffix}.json').write_text(json.dumps({
        'invoicesSent': len(invoices), 'batches': results, 'cashUnchanged': unchanged,
        'cashBefore': cash_before.json(), 'cashAfter': cash_after.json()
    }, ensure_ascii=False, indent=2), encoding='utf-8')
    full = requests.get(BASE + '/api/business/invoices?full=1', headers=headers, timeout=120)
    full.raise_for_status()
    data = full.json()
    (OUT / f'dev-invoices-after-{suffix}.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    items = data.get('items', [])
    invoice882 = next((item for item in items if str(item.get('invoice_number')) == '882'), None)
    print(json.dumps({'done': len(invoices), 'cashUnchanged': unchanged, 'serverInvoiceCount': len(items), 'invoice882': invoice882}, ensure_ascii=False, indent=2), flush=True)
    if not unchanged:
        raise RuntimeError('La trésorerie a changé pendant l’import officiel')


if __name__ == '__main__':
    main()
