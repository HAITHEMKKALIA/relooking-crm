import concurrent.futures
import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'official-update-20261225'
spec = importlib.util.spec_from_file_location('client_extract', ROOT / 'extract_official_clients.py')
extract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(extract)


def norm(value):
    return re.sub(r'\s+', ' ', str(value or '').strip()).casefold()


def phone(value):
    return re.sub(r'\D', '', str(value or ''))


def payload(detail, local=None):
    local = local or {}
    return {
        'officialUid': int(detail['officialUid']),
        'legacySourceRef': local.get('source_ref') if str(local.get('source_ref') or '').startswith('CL:') else None,
        'matchExistingId': int(local['id']) if local.get('id') is not None else None,
        'kind': detail.get('kind') or '', 'civility': detail.get('civility') or '',
        'lastName': detail['lastName'], 'firstName': detail['firstName'], 'email': detail.get('email') or '',
        'phone': detail.get('phone') or '', 'mobile': detail.get('mobile') or '',
        'mobileCountryCode': detail.get('mobileCountryCode') or '', 'mobileTerritory': detail.get('mobileTerritory') or {},
        'otherPhone': detail.get('otherPhone') or '', 'origin': detail.get('origin') or {},
        'address': detail.get('address') or '', 'postalCode': detail.get('postalCode') or '',
        'city': detail.get('city') or '', 'country': detail.get('country') or '',
        'ageRange': detail.get('ageRange') or {}, 'birthday': detail.get('birthday') or '',
        'reliability': detail.get('reliability') or {}, 'vaccination': detail.get('vaccination') or {},
        'satisfaction': int(float(detail.get('satisfaction') or 0)), 'accountingCode': detail.get('accountingCode') or '',
        'constraint': detail.get('constraint') or '', 'loyaltyPoints': float(detail.get('loyaltyPoints') or 0),
        'employee': detail.get('employee') or {}, 'comments': detail.get('comments') or '',
        'smsAccepted': bool(detail.get('smsAccepted')), 'newsletterAccepted': bool(detail.get('newsletterAccepted')),
        'totalRevenueCollected': detail.get('totalRevenueCollected'),
        'exchanges': detail.get('exchanges') or [], 'followup': detail.get('followup') or {},
        'statistics': detail.get('statistics') or {},
        'invoiceOfficialUids': [int(row['officialUid']) for row in detail.get('invoices') or [] if row.get('officialUid')],
    }


def main():
    comparison = json.loads((OUT / 'client-comparison-before.json').read_text(encoding='utf-8'))
    listing = json.loads((OUT / 'official-client-list.json').read_text(encoding='utf-8'))['rows']
    by_uid = {int(row['officialUid']): row for row in listing}
    targets = [int(row['officialUid']) for row in comparison['missingInDev']]
    if not targets:
        raise RuntimeError('Aucun client manquant à synchroniser')
    dev = json.loads((OUT / 'dev-clients-before.json').read_text(encoding='utf-8'))['clients']
    details = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        futures = {executor.submit(extract.fetch_client, by_uid[uid]): uid for uid in targets}
        for future in concurrent.futures.as_completed(futures):
            uid = futures[future]
            detail = future.result()
            if detail.get('error'):
                raise RuntimeError(f'Extraction client {uid}: {detail["error"]}')
            details.append(detail)
            print(json.dumps({'clientExtrait': uid, 'appointments': len(detail.get('appointments') or []), 'invoices': len(detail.get('invoices') or [])}), flush=True)
    details.sort(key=lambda row: int(row['officialUid']))
    clients = []
    matches = {}
    for detail in details:
        uid = int(detail['officialUid'])
        candidates = [row for row in dev if row.get('official_uid') is None and norm(row.get('last_name')) == norm(detail['lastName']) and norm(row.get('first_name')) == norm(detail['firstName'])]
        local = None
        if candidates:
            official_phones = {phone(detail.get('phone')), phone(detail.get('mobile'))} - {''}
            exact = []
            for row in candidates:
                local_phones = {phone(row.get('phone')), phone(row.get('mobile'))} - {''}
                if official_phones == local_phones:
                    exact.append(row)
            if len(exact) != 1:
                raise RuntimeError(f'Correspondance locale ambiguë ou non confirmée pour UID {uid}')
            local = exact[0]
            matches[uid] = {'mode': 'matchExistingId', 'id': int(local['id'])}
        else:
            matches[uid] = {'mode': 'insert', 'id': None}
        clients.append(payload(detail, local))
    result = {'count': len(clients), 'clients': clients}
    (OUT / 'sync-clients.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'client-details-delta.json').write_text(json.dumps({'count': len(details), 'clients': details}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'client-match-map.json').write_text(json.dumps(matches, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'count': len(clients), 'uids': [row['officialUid'] for row in clients], 'matches': matches}, ensure_ascii=False, indent=2), flush=True)


if __name__ == '__main__':
    main()
