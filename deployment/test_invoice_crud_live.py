import datetime as dt
import json
import os
from pathlib import Path
import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
OUT = Path(__file__).resolve().parent / 'official-invoices'
MARKER = 'TEST-FACTURE-' + dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
REPORT = {'marker': MARKER, 'steps': [], 'cleaned': False}
session = requests.Session()
invoice_id = None


def record(name, response=None, **extra):
    step = {'name': name, **extra}
    if response is not None:
        step['status'] = response.status_code
        try:
            step['response'] = response.json()
        except Exception:
            step['response'] = response.text[:500]
    REPORT['steps'].append(step)
    print(json.dumps(step, ensure_ascii=False), flush=True)


def request(method, url, expected, **kwargs):
    response = session.request(method, BASE + url, timeout=120, **kwargs)
    if response.status_code != expected:
        record('unexpected_response', response, method=method, url=url, expected=expected)
        raise RuntimeError(f'{method} {url}: attendu {expected}, obtenu {response.status_code}')
    return response


def body(total, items, paid=0, justification=None):
    taxable = total
    ht = round(taxable / 1.19, 3)
    result = {
        'issuedAt': '2026-12-23', 'employeeName': 'FAT Fat',
        'client': {'lastName': 'TEST', 'firstName': 'FACTURE', 'phone': '00000000'},
        'items': items, 'subtotalHt': ht, 'taxAmount': round(taxable - ht, 3),
        'totalTtc': total, 'paidTtc': paid, 'method': 'Espèce', 'note': MARKER,
        'pdfComment': MARKER + ' commentaire PDF', 'justification': justification or ''
    }
    return result


def item(label, price=100, sessions=2):
    return {
        'label': label, 'quantity': 1, 'unitPriceTtc': price, 'discountTtc': 0,
        'taxRate': 19, 'sessions': sessions, 'discountText': '-',
        'unitPriceHt': round(price / 1.19, 6), 'lineTotalTtc': price
    }


def full_invoice():
    data = request('GET', '/api/business/invoices?full=1', 200).json()
    return next((entry for entry in data.get('items', []) if str(entry.get('invoice_number')) == MARKER), None)


def cleanup():
    global invoice_id
    if not invoice_id:
        return
    response = session.delete(BASE + f'/api/business/invoices/{invoice_id}/test-cleanup', timeout=120)
    record('cleanup', response)
    response.raise_for_status()
    if full_invoice() is not None:
        raise RuntimeError('La facture de test existe encore après nettoyage')
    credits = request('GET', '/api/business/invoices/credits', 200).json().get('items', [])
    if any(str(entry.get('invoice_id') or entry.get('invoiceId') or '') == str(invoice_id) for entry in credits):
        raise RuntimeError('Un avoir de test existe encore après nettoyage')
    movements = request('GET', '/api/business/cash/movements', 200, params={'q': MARKER, 'includeVoided': '1', 'limit': 200}).json().get('items', [])
    active = [entry for entry in movements if entry.get('invoiceId') == invoice_id and not entry.get('voidedAt')]
    if active:
        raise RuntimeError('Des mouvements de caisse de test sont encore actifs')
    REPORT['cleaned'] = True
    record('cleanup_verified', movementsFound=len(movements), activeMovements=len(active))


try:
    auth = session.post(BASE + '/api/auth/login', json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']}, timeout=30)
    auth.raise_for_status()
    token = auth.json().get('token')
    session.headers['Authorization'] = 'Bearer ' + token
    request('PUT', '/api/business/invoices/by-number/' + MARKER, 400, json=body(100, []))
    record('invalid_empty_invoice_rejected')
    cash_baseline = request('GET', '/api/business/cash/summary', 200).json()

    created = request('PUT', '/api/business/invoices/by-number/' + MARKER, 201, json={**body(100, [item(MARKER + ' ligne A')]), 'isNew': True}).json()
    invoice_id = created['id']
    current = full_invoice()
    assert current and len(current['lines']) == 1 and current['source_ref'].startswith('FRONT:')
    assert float(current['lines'][0]['sessions_count']) == 2
    record('create_and_read', id=invoice_id, lines=len(current['lines']))

    request('PUT', '/api/business/invoices/by-number/' + MARKER, 400, json=body(150, [item(MARKER + ' ligne A'), item(MARKER + ' ligne B', 50, 1)], 50))
    record('update_without_justification_rejected')
    request('PUT', '/api/business/invoices/by-number/' + MARKER, 200, json=body(150, [item(MARKER + ' ligne A'), item(MARKER + ' ligne B', 50, 1)], 50, MARKER + ' ajout ligne'))
    current = full_invoice()
    assert len(current['lines']) == 2 and float(current['paid_ttc']) == 50 and len(current['payments']) == 1
    assert len(current['invoiceHistory']) >= 1
    record('add_line_payment_and_history', lines=len(current['lines']), payments=len(current['payments']))

    request('PUT', '/api/business/invoices/by-number/' + MARKER, 200, json=body(100, [item(MARKER + ' ligne A')], 50, MARKER + ' suppression ligne'))
    current = full_invoice()
    assert len(current['lines']) == 1
    record('remove_line', lines=len(current['lines']))

    request('POST', f'/api/business/invoices/{invoice_id}/payments', 201, json={'amountTtc': 25, 'method': 'Espèce', 'paidAt': '2026-12-23', 'note': MARKER + ' second paiement'})
    current = full_invoice()
    assert len(current['payments']) == 2 and float(current['paid_ttc']) == 75
    record('second_payment', payments=len(current['payments']), paid=current['paid_ttc'])

    request('POST', f'/api/business/invoices/{invoice_id}/credits', 400, json={'amountTtc': 20, 'creditType': 'Régularisation', 'comment': ''})
    record('credit_without_comment_rejected')
    request('POST', f'/api/business/invoices/{invoice_id}/credits', 201, json={'amountTtc': 20, 'creditType': 'Régularisation', 'comment': MARKER + ' avoir'})
    current = full_invoice()
    assert float(current['credit_total']) == 20, f"Total d’avoir inattendu : {current.get('credit_total')}"
    credits = request('GET', '/api/business/invoices/credits', 200).json().get('items', [])
    matching_credits = [entry for entry in credits if str(entry.get('invoice_id') or entry.get('invoiceId') or '') == str(invoice_id)]
    assert matching_credits, 'Avoir créé absent de la liste des avoirs'
    record('credit_and_history', credit=current['credit_total'], creditId=matching_credits[0].get('id'), historyRows=len(current.get('invoiceHistory', [])))

    filtered = request('GET', '/api/business/invoices', 200, params={'from': '2026-12-23', 'to': '2026-12-23'}).json().get('items', [])
    assert any(entry.get('invoice_number') == MARKER for entry in filtered)
    record('date_filter_and_search', found=True)
except Exception as error:
    REPORT['error'] = str(error)
    print(json.dumps({'error': REPORT['error']}, ensure_ascii=False), flush=True)
finally:
    try:
        if invoice_id:
            cleanup()
        if 'cash_baseline' in locals():
            cash_after = request('GET', '/api/business/cash/summary', 200).json()
            REPORT['cashReturnedToBaseline'] = cash_baseline == cash_after
            record('cash_baseline_verified', unchanged=REPORT['cashReturnedToBaseline'])
    except Exception as cleanup_error:
        REPORT['cleanupError'] = str(cleanup_error)
        print(json.dumps({'cleanupError': REPORT['cleanupError']}, ensure_ascii=False), flush=True)
    (OUT / 'invoice-crud-test-report.json').write_text(json.dumps(REPORT, ensure_ascii=False, indent=2), encoding='utf-8')

if REPORT.get('error') or REPORT.get('cleanupError') or not REPORT['cleaned'] or not REPORT.get('cashReturnedToBaseline'):
    raise SystemExit(1)
print(json.dumps({'ok': True, 'marker': MARKER, 'cleaned': True, 'cashReturnedToBaseline': True}), flush=True)
