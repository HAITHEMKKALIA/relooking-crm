import copy
import importlib.util
import json
import os
import re
from pathlib import Path

import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'official-update-20261225'
OFFICIAL = 'https://belvedere.crm.easy-beaute.com'


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


extract = load_module('invoice_extract', ROOT / 'extract_official_invoice_details.py')
normalize = load_module('invoice_normalize', ROOT / 'normalize_official_invoices.py')


def official_session():
    session = requests.Session()
    session.headers['User-Agent'] = 'Mozilla/5.0 RelookingReadonlyDeltaAudit/1.0'
    response = session.post(OFFICIAL + '/admin/authenticate/login', data={
        'login': os.environ['OFFICIAL_LOGIN'], 'passwd': os.environ['OFFICIAL_PASSWORD'], 'submit': 'Connexion'
    }, timeout=30)
    response.raise_for_status()
    if 'id="passwd"' in response.text:
        raise RuntimeError('Authentification officielle refusée')
    return session


def normalized_detail(base, detail):
    item = copy.deepcopy(base)
    lines = []
    for index, cells in enumerate(detail.get('lines', [])[1:], 1):
        if len(cells) < 7:
            continue
        quantity = normalize.money(cells[2]) or 1
        total_ttc = normalize.money(cells[6])
        lines.append({
            'position': index, 'label': normalize.text(cells[0]), 'sessions': normalize.money(cells[1]) or 1,
            'quantity': quantity, 'discountText': normalize.text(cells[3]), 'taxRate': normalize.money(cells[4]),
            'unitPriceHt': normalize.money(cells[5]), 'totalTtc': total_ttc,
            'unitPriceTtc': round(total_ttc / quantity, 6) if quantity else total_ttc,
        })
    payments = []
    for cells in detail.get('payments', []):
        if len(cells) >= 4 and re.search(r'Règlement n°\s*\d+', cells[0], re.I):
            payments.append({
                'position': len(payments) + 1, 'label': normalize.text(cells[0]), 'method': normalize.text(cells[1]),
                'paidAt': normalize.iso_date(cells[2]), 'paidAtLabel': normalize.text(cells[2]), 'amountTtc': normalize.money(cells[3]),
            })
    sessions = []
    for cells in detail.get('sessions', [])[1:]:
        if len(cells) >= 4 and re.fullmatch(r'\d+', normalize.text(cells[0])):
            sessions.append({
                'position': len(sessions) + 1, 'sessionNumber': int(cells[0]), 'label': normalize.text(cells[1]),
                'startsAt': normalize.iso_datetime(cells[2]), 'startsAtLabel': normalize.text(cells[2]), 'room': normalize.text(cells[3]),
            })
    totals_rows = [row for row in detail.get('totals', []) if len(row) >= 2]
    payment_total_rows = [row for row in detail.get('payments', []) if len(row) >= 2 and not re.search(r'Règlement n°', row[0], re.I)]
    paid_ttc = round(sum(payment['amountTtc'] for payment in payments), 3)
    remaining = normalize.named_total(payment_total_rows, 'Reste à payer')
    if not any(row and normalize.norm('Reste à payer') in normalize.norm(row[0]) for row in payment_total_rows):
        remaining = round(max(0, float(item['totalTtc']) - paid_ttc), 3)
    item.update({
        'paidTtc': paid_ttc, 'remainingTtc': remaining,
        'subtotalHt': normalize.named_total(totals_rows, 'Total HT'), 'taxAmount': normalize.named_total(totals_rows, 'Total Tva'),
        'globalDiscount': normalize.named_total(totals_rows, 'Remise globale'), 'discountTotal': normalize.named_total(totals_rows, 'Total remise'),
        'creditTotal': normalize.named_total(payment_total_rows, 'Total Avoir comptable'),
        'lines': lines, 'totals': totals_rows, 'payments': payments, 'paymentTotals': payment_total_rows, 'sessions': sessions,
        'vouchers': [row for row in detail.get('vouchers', [])[1:] if not any('Aucun bon' in cell for cell in row)],
        'invoiceHistory': detail.get('invoiceHistory', [])[1:], 'paymentHistory': detail.get('paymentHistory', [])[1:],
    })
    return item


def payment_date_label(row):
    explicit = normalize.text(row.get('paid_at_label'))
    if explicit:
        return explicit
    match = re.match(r'(\d{4})-(\d{2})-(\d{2})', str(row.get('paid_at') or ''))
    return f'{match[3]}/{match[2]}/{match[1]}' if match else ''


def actual_invoice(item):
    def number(value):
        return round(float(value or 0), 6)
    return {
        'officialUid': int(item.get('official_uid') or 0), 'number': str(item.get('invoice_number') or ''),
        'statusLabel': item.get('official_status') or '', 'issuedAt': str(item.get('issued_at') or '')[:10] or None,
        'modifiedAt': str(item.get('modified_on') or '')[:10] or None, 'employeeName': item.get('employee_name') or '',
        'paymentMode': item.get('payment_mode') or '', 'totalTtc': number(item.get('total_ttc')), 'paidTtc': number(item.get('paid_ttc')),
        'remainingTtc': round(max(0, number(item.get('total_ttc')) - number(item.get('paid_ttc')) - number(item.get('credit_total'))), 3),
        'internalComment': item.get('internal_comment') or '', 'subtotalHt': number(item.get('subtotal_ht')),
        'taxAmount': number(item.get('tax_amount')), 'globalDiscount': number(item.get('global_discount')),
        'discountTotal': number(item.get('discount_total')), 'creditTotal': number(item.get('credit_total')),
        'lines': [{'position': int(row.get('position') or 0), 'label': row.get('label') or '', 'sessions': number(row.get('sessions_count')),
                   'quantity': number(row.get('quantity')), 'discountText': row.get('discount_text') or '', 'taxRate': number(row.get('tax_rate')),
                   'unitPriceHt': number(row.get('unit_price_ht')), 'totalTtc': number(row.get('line_total_ttc')),
                   'unitPriceTtc': number(row.get('unit_price_ttc'))} for row in item.get('lines') or []],
        'payments': [{'position': int(row.get('position') or index + 1), 'label': row.get('label') or row.get('note') or '', 'method': row.get('method') or '',
                      'paidAt': str(row.get('paid_at') or '')[:10] or None, 'paidAtLabel': payment_date_label(row),
                      'amountTtc': number(row.get('amount_ttc'))} for index, row in enumerate(item.get('payments') or [])],
        'sessions': [{'position': int(row.get('position') or 0), 'sessionNumber': int(row.get('session_number') or 0), 'label': row.get('label') or '',
                      'startsAt': str(row.get('starts_at') or '') or None, 'startsAtLabel': row.get('starts_at_label') or '', 'room': row.get('room') or ''}
                     for row in item.get('sessions') or []],
        'totals': item.get('totals') or [], 'paymentTotals': item.get('paymentTotals') or [],
        'invoiceHistory': item.get('invoiceHistory') or [], 'paymentHistory': item.get('paymentHistory') or [], 'vouchers': item.get('vouchers') or [],
    }


def expected_invoice(item):
    return {key: value for key, value in item.items() if key in (
        'officialUid', 'number', 'statusLabel', 'issuedAt', 'modifiedAt', 'employeeName', 'paymentMode', 'totalTtc', 'paidTtc',
        'remainingTtc', 'internalComment', 'subtotalHt', 'taxAmount', 'globalDiscount', 'discountTotal', 'creditTotal',
        'lines', 'payments', 'sessions', 'totals', 'paymentTotals', 'invoiceHistory', 'paymentHistory', 'vouchers')}


def differences(expected, actual, path='', output=None):
    output = output if output is not None else []
    if isinstance(expected, dict):
        for key in expected:
            differences(expected[key], actual.get(key) if isinstance(actual, dict) else None, f'{path}.{key}' if path else key, output)
    elif isinstance(expected, list):
        if not isinstance(actual, list) or len(expected) != len(actual):
            output.append({'path': path + '.length', 'official': len(expected), 'dev': len(actual) if isinstance(actual, list) else actual})
        if isinstance(actual, list):
            for index, (left, right) in enumerate(zip(expected, actual)):
                differences(left, right, f'{path}[{index}]', output)
    elif isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
        if abs(float(expected) - float(actual)) > 0.00001:
            output.append({'path': path, 'official': expected, 'dev': actual})
    elif expected != actual:
        output.append({'path': path, 'official': expected, 'dev': actual})
    return output


def current_listing_base():
    soup = BeautifulSoup((OUT / 'official-billing-list.html').read_text(encoding='utf-8'), 'html.parser')
    result = {}
    for anchor in soup.select('a[href*="/billing/index/see/id/"]'):
        match = re.search(r'/see/id/(\d+)', anchor.get('href', ''))
        row = anchor.find_parent('tr')
        if not match or not row or not normalize.text(anchor.get_text(' ', strip=True)):
            continue
        uid = int(match.group(1))
        if uid in result:
            continue
        cells = [normalize.text(cell.get_text(' ', strip=True)) for cell in row.find_all(['th', 'td'], recursive=False)]
        if len(cells) < 9:
            continue
        client_anchor = row.select_one('a[href*="/account/user/edit/id/"]')
        client_href = client_anchor.get('href', '') if client_anchor else ''
        client_match = re.search(r'/edit/id/(\d+)', client_href)
        display_name = normalize.text(client_anchor.get_text(' ', strip=True) if client_anchor else cells[4])
        full_client = re.sub(r'^(Mr|Mme|Mlle)\s+', '', display_name)
        parts = full_client.split(' ', 1)
        comment = row.select_one('textarea[name="comment"]')
        created = re.search(r'\d{2}/\d{2}/\d{4}', cells[1])
        modified = re.search(r'Modifier le\s*:\s*(\d{2}/\d{2}/\d{4})', cells[1])
        result[uid] = {
            'officialUid': uid, 'number': normalize.text(cells[2]), 'sourceRef': f'OFF:{uid}',
            'statusLabel': normalize.text(anchor.get('title')), 'issuedAt': normalize.iso_date(created[0] if created else cells[1]),
            'modifiedAt': normalize.iso_date(modified[1]) if modified else None,
            'employeeName': normalize.text(cells[3]),
            'client': {
                'civility': display_name.split(' ', 1)[0] if display_name.startswith(('Mr ', 'Mme ', 'Mlle ')) else '',
                'lastName': parts[0], 'firstName': parts[1] if len(parts) > 1 else '', 'phone': '',
                'officialId': int(client_match.group(1)) if client_match else None, 'displayName': display_name,
            },
            'paymentMode': normalize.text(cells[6]), 'totalTtc': normalize.money(cells[7]),
            'paidTtc': 0, 'remainingTtc': normalize.money(cells[7]),
            'internalComment': normalize.text(comment.get_text(' ', strip=True) if comment else ''),
            'listItems': normalize.text(cells[5]),
        }
    return result


def main():
    comparison = json.loads((OUT / 'comparison-before.json').read_text(encoding='utf-8'))
    uids = comparison['invoiceOfficialUids']
    base_by_uid = current_listing_base()
    missing_base = [uid for uid in uids if uid not in base_by_uid]
    if missing_base:
        raise RuntimeError(f'Factures absentes de la liste officielle : {missing_base}')
    before = json.loads((OUT / 'dev-before.json').read_text(encoding='utf-8'))['invoices']
    dev_by_uid = {int(item.get('official_uid') or 0): item for item in before}
    session = official_session()
    expected_items, details = [], []
    for uid in uids:
        response = session.get(OFFICIAL + f'/billing/index/see/id/{uid}', timeout=60)
        response.raise_for_status()
        if 'id="passwd"' in response.text:
            raise RuntimeError(f'Session expirée pour facture {uid}')
        detail = extract.parse_detail(uid, response.text)
        details.append(detail)
        expected_items.append(normalized_detail(base_by_uid[uid], detail))
        print(f'Facture {base_by_uid[uid]["number"]} / UID {uid} extraite', flush=True)
    report = {'count': len(expected_items), 'same': [], 'different': [], 'missing': []}
    for expected in expected_items:
        uid = int(expected['officialUid'])
        actual = dev_by_uid.get(uid)
        if not actual:
            report['missing'].append(uid)
            continue
        found = differences(expected_invoice(expected), actual_invoice(actual))
        if found:
            report['different'].append({'officialUid': uid, 'number': expected['number'], 'differences': found})
        else:
            report['same'].append(uid)
    (OUT / 'official-invoice-details.json').write_text(json.dumps({'count': len(details), 'details': details}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'normalized-invoices-update.json').write_text(json.dumps({'count': len(expected_items), 'invoices': expected_items}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'invoice-comparison-before.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)


if __name__ == '__main__':
    main()
