import json
import re
import sys
from collections import Counter
from pathlib import Path

OUT = Path(__file__).resolve().parent / 'official-invoices'
SOURCE = OUT / 'normalized-invoices.json'
TARGET = OUT / (sys.argv[1] if len(sys.argv) > 1 else 'dev-invoices-after-full.json')
REPORT = OUT / 'post-import-diff.json'


def number(value, places=3):
    return round(float(value or 0), places)


def date_label(value):
    match = re.match(r'(\d{4})-(\d{2})-(\d{2})', str(value or ''))
    return f'{match[3]}/{match[2]}/{match[1]}' if match else ''


def cells(value):
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, list) else []
        except Exception:
            return []
    return []


def canonical_server(invoice):
    payments = []
    for index, payment in enumerate(invoice.get('payments', []), 1):
        match = re.search(r':P:(\d+)$', str(payment.get('source_ref') or ''))
        paid_at = payment.get('paid_at') or ''
        payments.append({
            'position': int(match[1]) if match else index,
            'label': payment.get('note') or '',
            'method': payment.get('method') or '',
            'paidAt': str(paid_at)[:10] or None,
            'paidAtLabel': date_label(paid_at),
            'amountTtc': number(payment.get('amount_ttc'))
        })
    return {
        'officialUid': invoice.get('official_uid'),
        'number': str(invoice.get('invoice_number') or ''),
        'sourceRef': invoice.get('source_ref'),
        'statusLabel': invoice.get('official_status') or '',
        'issuedAt': invoice.get('issued_at'),
        'modifiedAt': invoice.get('modified_on'),
        'employeeName': invoice.get('employee_name') or '',
        'client': {
            'civility': invoice.get('civility') or '',
            'lastName': invoice.get('last_name') or '',
            'firstName': invoice.get('first_name') or '',
            'phone': invoice.get('phone') or ''
        },
        'paymentMode': invoice.get('payment_mode') or '',
        'totalTtc': number(invoice.get('total_ttc')),
        'paidTtc': number(invoice.get('paid_ttc')),
        'internalComment': invoice.get('internal_comment') or '',
        'subtotalHt': number(invoice.get('subtotal_ht')),
        'taxAmount': number(invoice.get('tax_amount')),
        'globalDiscount': number(invoice.get('global_discount')),
        'discountTotal': number(invoice.get('discount_total')),
        'creditTotal': number(invoice.get('credit_total')),
        'lines': sorted([{
            'position': line.get('position') or index,
            'label': line.get('label') or '',
            'sessions': number(line.get('sessions_count')),
            'quantity': number(line.get('quantity')),
            'discountText': line.get('discount_text') or '',
            'taxRate': number(line.get('tax_rate')),
            'unitPriceHt': number(line.get('unit_price_ht')),
            'totalTtc': number(line.get('line_total_ttc')),
            'unitPriceTtc': number(line.get('unit_price_ttc'), 6)
        } for index, line in enumerate(invoice.get('lines', []), 1)], key=lambda line: line['position']),
        'totals': cells(invoice.get('totals')),
        'payments': sorted(payments, key=lambda payment: payment['position']),
        'paymentTotals': cells(invoice.get('paymentTotals')),
        'sessions': sorted([{
            'position': session.get('position') or index,
            'sessionNumber': session.get('session_number'),
            'label': session.get('label') or '',
            'startsAt': session.get('starts_at'),
            'startsAtLabel': session.get('starts_at_label') or '',
            'room': session.get('room') or ''
        } for index, session in enumerate(invoice.get('sessions', []), 1)], key=lambda session: session['position']),
        'vouchers': cells(invoice.get('vouchers')),
        'invoiceHistory': cells(invoice.get('invoiceHistory')),
        'paymentHistory': cells(invoice.get('paymentHistory'))
    }


def canonical_expected(invoice):
    result = {key: value for key, value in invoice.items() if key not in ('remainingTtc', 'listItems')}
    result['client'] = {key: invoice['client'].get(key) or '' for key in ('civility', 'lastName', 'firstName', 'phone')}
    return result


def differences(expected, actual, path='', output=None):
    output = output if output is not None else []
    if type(expected) != type(actual) and not (isinstance(expected, (int, float)) and isinstance(actual, (int, float))):
        output.append({'path': path, 'expected': expected, 'actual': actual})
    elif isinstance(expected, dict):
        for key in expected:
            differences(expected[key], actual.get(key), f'{path}.{key}' if path else key, output)
    elif isinstance(expected, list):
        if len(expected) != len(actual):
            output.append({'path': path + '.length', 'expected': len(expected), 'actual': len(actual)})
        for index, (left, right) in enumerate(zip(expected, actual)):
            differences(left, right, f'{path}[{index}]', output)
    elif isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
        if abs(expected - actual) > 0.000001:
            output.append({'path': path, 'expected': expected, 'actual': actual})
    elif expected != actual:
        output.append({'path': path, 'expected': expected, 'actual': actual})
    return output


def main():
    expected_items = json.loads(SOURCE.read_text(encoding='utf-8'))['invoices']
    actual_items = json.loads(TARGET.read_text(encoding='utf-8')).get('items', [])
    actual_by_number = {str(item.get('invoice_number')): item for item in actual_items if item.get('official_uid') is not None}
    missing = []
    samples = []
    fields = Counter()
    compared = 0
    different_invoice_count = 0
    preserved_phones = []
    totals = {'lines': 0, 'payments': 0, 'sessions': 0, 'invoiceHistoryRows': 0, 'paymentHistoryRows': 0}
    for expected in expected_items:
        number_ref = expected['number']
        actual = actual_by_number.get(number_ref)
        if not actual:
            missing.append(number_ref)
            continue
        compared += 1
        canonical = canonical_server(actual)
        expected_canonical = canonical_expected(expected)
        if not expected_canonical['client']['phone'] and canonical['client']['phone']:
            expected_canonical['client']['phone'] = canonical['client']['phone']
            preserved_phones.append(number_ref)
        for key, target_key in [('lines', 'lines'), ('payments', 'payments'), ('sessions', 'sessions'), ('invoiceHistory', 'invoiceHistoryRows'), ('paymentHistory', 'paymentHistoryRows')]:
            totals[target_key] += len(canonical[key])
        found = differences(expected_canonical, canonical)
        for item in found:
            fields[item['path'].split('[')[0]] += 1
        if found:
            different_invoice_count += 1
        if found and len(samples) < 100:
            samples.append({'number': number_ref, 'officialUid': expected['officialUid'], 'differences': found[:30]})
    unexpected = sorted(set(actual_by_number) - {item['number'] for item in expected_items})
    report = {
        'expectedInvoices': len(expected_items), 'comparedInvoices': compared,
        'missingInDev': missing, 'unexpectedOfficialNumbers': unexpected,
        'differentInvoices': different_invoice_count,
        'preservedNonEmptyClientPhones': preserved_phones,
        'fieldDifferenceCounts': dict(fields), 'samples': samples, 'serverTotals': totals
    }
    REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if missing or unexpected or samples:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
