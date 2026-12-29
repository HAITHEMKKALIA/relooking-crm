import json
import re
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT.parent / 'source' / 'relookingcrm-selecteur-couleur'
OUT = ROOT / 'official-invoices'


def text(value):
    return re.sub(r'\s+', ' ', str(value or '').replace('\u00a0', ' ')).strip()


def norm(value):
    value = unicodedata.normalize('NFD', text(value).lower())
    return ''.join(c for c in value if unicodedata.category(c) != 'Mn')


def money(value):
    found = re.search(r'-?\d[\d\s]*(?:,\d+)?', str(value or ''))
    if not found:
        return 0.0
    return float(found.group(0).replace(' ', '').replace(',', '.'))


def iso_date(value):
    match = re.search(r'(\d{2})/(\d{2})/(\d{4})', str(value or ''))
    return f'{match[3]}-{match[2]}-{match[1]}' if match else None


def iso_datetime(value):
    match = re.search(r'(\d{2})/(\d{2})/(\d{4})\s*-\s*(\d{2}):(\d{2})', str(value or ''))
    return f'{match[3]}-{match[2]}-{match[1]} {match[4]}:{match[5]}:00' if match else None


def named_total(rows, needle):
    for row in rows:
        if row and norm(needle) in norm(row[0]):
            return money(row[-1])
    return 0.0


def main():
    listing = json.loads((OUT / 'invoice-list.json').read_text(encoding='utf-8'))
    details = json.loads((OUT / 'invoice-details.json').read_text(encoding='utf-8'))
    detail_by_uid = {int(item['uid']): item for item in details['details']}
    legacy = json.loads((SOURCE / 'data' / 'official-db.json').read_text(encoding='utf-8'))
    clients = {}
    for row in legacy.get('CL', []):
        civility, last_name, first_name = text(row[1]), text(row[2]), text(row[3])
        if last_name or first_name:
            clients.setdefault(norm(f'{last_name} {first_name}'), {
                'civility': civility, 'lastName': last_name, 'firstName': first_name,
                'phone': text(row[6]) if len(row) > 6 else ''
            })

    invoices = []
    errors = []
    for row in listing['rows']:
        uid = int(row['uid'])
        detail = detail_by_uid.get(uid)
        if not detail or detail.get('error'):
            errors.append({'uid': uid, 'error': (detail or {}).get('error', 'missing_detail')})
            continue
        full_client = re.sub(r'^(Mr|Mme|Mlle)\s+', '', text(row['client']))
        client = dict(clients.get(norm(full_client), {}))
        if not client:
            parts = full_client.split(' ', 1)
            client = {
                'civility': text(row['client']).split(' ', 1)[0] if text(row['client']).startswith(('Mr ', 'Mme ', 'Mlle ')) else '',
                'lastName': parts[0], 'firstName': parts[1] if len(parts) > 1 else '', 'phone': ''
            }
        client['officialId'] = row.get('clientOfficialId')
        client['displayName'] = text(row['client'])

        lines = []
        for index, cells in enumerate(detail.get('lines', [])[1:], 1):
            if len(cells) < 7:
                continue
            quantity = money(cells[2]) or 1
            total_ttc = money(cells[6])
            lines.append({
                'position': index, 'label': text(cells[0]), 'sessions': money(cells[1]) or 1,
                'quantity': quantity, 'discountText': text(cells[3]), 'taxRate': money(cells[4]),
                'unitPriceHt': money(cells[5]), 'totalTtc': total_ttc,
                'unitPriceTtc': round(total_ttc / quantity, 6) if quantity else total_ttc
            })

        payments = []
        for cells in detail.get('payments', []):
            if len(cells) >= 4 and re.search(r'Règlement n°\s*\d+', cells[0], re.I):
                payments.append({
                    'position': len(payments) + 1, 'label': text(cells[0]), 'method': text(cells[1]),
                    'paidAt': iso_date(cells[2]), 'paidAtLabel': text(cells[2]), 'amountTtc': money(cells[3])
                })

        sessions = []
        for cells in detail.get('sessions', [])[1:]:
            if len(cells) >= 4 and re.fullmatch(r'\d+', text(cells[0])):
                sessions.append({
                    'position': len(sessions) + 1, 'sessionNumber': int(cells[0]), 'label': text(cells[1]),
                    'startsAt': iso_datetime(cells[2]), 'startsAtLabel': text(cells[2]), 'room': text(cells[3])
                })

        totals_rows = [r for r in detail.get('totals', []) if len(r) >= 2]
        payment_total_rows = [r for r in detail.get('payments', []) if len(r) >= 2 and not re.search(r'Règlement n°', r[0], re.I)]
        paid_ttc = round(sum(p['amountTtc'] for p in payments), 3)
        total_ttc = money(row['total'])
        remaining = named_total(payment_total_rows, 'Reste à payer')
        if not any(r and norm('Reste à payer') in norm(r[0]) for r in payment_total_rows):
            remaining = round(max(0, total_ttc - paid_ttc), 3)
        date_label = text(row['date'])
        modified = re.search(r'Modifier le\s*:\s*(\d{2}/\d{2}/\d{4})', date_label)
        created = re.search(r'\d{2}/\d{2}/\d{4}', date_label)

        invoices.append({
            'officialUid': uid, 'number': text(row['ref']), 'sourceRef': f'OFF:{uid}',
            'statusLabel': text(row['status']), 'issuedAt': iso_date(created[0] if created else row['date']),
            'modifiedAt': iso_date(modified[1]) if modified else None,
            'employeeName': text(row['employee']), 'client': client,
            'paymentMode': text(row['payment']), 'totalTtc': total_ttc, 'paidTtc': paid_ttc,
            'remainingTtc': remaining, 'internalComment': text(row['comment']),
            'subtotalHt': named_total(totals_rows, 'Total HT'),
            'taxAmount': named_total(totals_rows, 'Total Tva'),
            'globalDiscount': named_total(totals_rows, 'Remise globale'),
            'discountTotal': named_total(totals_rows, 'Total remise'),
            'creditTotal': named_total(payment_total_rows, 'Total Avoir comptable'),
            'listItems': text(row['items']), 'lines': lines, 'totals': totals_rows,
            'payments': payments, 'paymentTotals': payment_total_rows, 'sessions': sessions,
            'vouchers': [r for r in detail.get('vouchers', [])[1:] if not any('Aucun bon' in c for c in r)],
            'invoiceHistory': detail.get('invoiceHistory', [])[1:],
            'paymentHistory': detail.get('paymentHistory', [])[1:]
        })

    result = {
        'source': listing['source'], 'fetchedAt': listing['fetchedAt'],
        'count': len(invoices), 'invoices': invoices, 'errors': errors
    }
    (OUT / 'normalized-invoices.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    summary = {
        'invoices': len(invoices), 'errors': len(errors), 'lines': sum(len(i['lines']) for i in invoices),
        'payments': sum(len(i['payments']) for i in invoices), 'sessions': sum(len(i['sessions']) for i in invoices),
        'invoiceHistoryRows': sum(len(i['invoiceHistory']) for i in invoices),
        'paymentHistoryRows': sum(len(i['paymentHistory']) for i in invoices),
        'clientsMatchedFromLegacy': sum(1 for i in invoices if norm(i['client']['lastName'] + ' ' + i['client']['firstName']) in clients),
        'missingIssuedAt': sum(1 for i in invoices if not i['issuedAt']),
        'missingPaymentDate': sum(1 for i in invoices for p in i['payments'] if not p['paidAt']),
        'missingSessionDate': sum(1 for i in invoices for s in i['sessions'] if not s['startsAt'])
    }
    (OUT / 'normalization-summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
