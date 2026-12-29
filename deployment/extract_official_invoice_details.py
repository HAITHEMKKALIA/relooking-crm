import concurrent.futures
import datetime as dt
import json
import os
import re
import threading
import time
from pathlib import Path

import requests
from bs4 import BeautifulSoup

BASE = 'https://belvedere.crm.easy-beaute.com'
OUT = Path(__file__).resolve().parent / 'official-invoices'
LISTING = OUT / 'invoice-list.json'
CHECKPOINT = OUT / 'invoice-details.jsonl'
FINAL = OUT / 'invoice-details.json'
LOGIN = os.environ['OFFICIAL_LOGIN']
PASSWORD = os.environ['OFFICIAL_PASSWORD']
THREAD_LOCAL = threading.local()


def clean(value):
    return re.sub(r'\s+', ' ', str(value or '').replace('\xa0', ' ')).strip()


def session():
    if not hasattr(THREAD_LOCAL, 'session'):
        current = requests.Session()
        current.headers['User-Agent'] = 'Mozilla/5.0 RelookingInvoiceReadonlySync/1.0'
        response = current.post(BASE + '/admin/authenticate/login', data={'login': LOGIN, 'passwd': PASSWORD, 'submit': 'Connexion'}, timeout=30)
        response.raise_for_status()
        if 'id="passwd"' in response.text:
            raise RuntimeError('Authentification officielle refusée')
        THREAD_LOCAL.session = current
    return THREAD_LOCAL.session


def rows(table, invoice_history=False):
    result = []
    for row in table.select('tr'):
        cells = row.find_all(['th', 'td'], recursive=False)
        values = [clean(cell.get_text(' ', strip=True)) for cell in cells]
        if values and invoice_history and cells:
            status = cells[0].select_one('span[title]')
            if status and status.get('title') in ('Oui', 'Non'):
                values[0] = status.get('title')
            download = cells[-1].select_one('a[title]')
            if download:
                values[-1] = clean(download.get('title'))
            result.append(values)
        elif values:
            result.append(values)
    return result


def panel_title(table):
    panel = table.find_parent('div', class_='panel')
    title = panel.select_one('.panel-title') if panel else None
    return clean(title.get_text(' ', strip=True)) if title else ''


def parse_detail(uid, html):
    soup = BeautifulSoup(html, 'html.parser')
    detail = {'uid': uid, 'lines': [], 'totals': [], 'payments': [], 'sessions': [], 'vouchers': [], 'invoiceHistory': [], 'paymentHistory': []}
    for table in soup.select('table'):
        title = panel_title(table)
        current = rows(table, title == 'Historique de modification de cette facture')
        if not current:
            continue
        first_cells = [clean(row[0]) for row in current if row]
        if 'Prestations' in first_cells and any(row[:3] == ['Libellé', 'Séances', 'Qté'] for row in current):
            header_index = next(i for i, row in enumerate(current) if row[:3] == ['Libellé', 'Séances', 'Qté'])
            detail['lines'] = [current[header_index]] + current[header_index + 1:]
        elif 'Total commande' in first_cells:
            detail['totals'] = current
        elif any(value.startswith('Paiement en') for value in first_cells):
            detail['payments'] = [row for row in current if not clean(row[0]).startswith('Paiement en') and row[:2] != ['Règlements', 'Type de paiement']]
        elif title == 'Séances correspondantes à cette facture':
            detail['sessions'] = current
        elif title == 'Bons correspondants à cette facture':
            detail['vouchers'] = current
        elif title == 'Historique de modification de cette facture':
            detail['invoiceHistory'] = current
        elif title == 'Historique de modification des paiements':
            detail['paymentHistory'] = current
    if not detail['lines'] or not detail['totals']:
        raise RuntimeError(f'Structure de facture incomplète pour UID {uid}')
    return detail


def fetch(item):
    uid = int(item['uid'])
    url = BASE + f'/billing/index/see/id/{uid}'
    last_error = None
    for attempt in range(3):
        try:
            response = session().get(url, timeout=45)
            response.raise_for_status()
            if 'id="passwd"' in response.text:
                if hasattr(THREAD_LOCAL, 'session'):
                    del THREAD_LOCAL.session
                raise RuntimeError('Session expirée')
            return parse_detail(uid, response.text)
        except Exception as error:
            last_error = str(error)
            time.sleep(1.5 * (attempt + 1))
    return {'uid': uid, 'error': last_error or 'unknown_error'}


def main():
    listing = json.loads(LISTING.read_text(encoding='utf-8'))
    items = listing['rows']
    expected = {int(item['uid']) for item in items}
    details = {}
    if CHECKPOINT.exists():
        for line in CHECKPOINT.read_text(encoding='utf-8').splitlines():
            if not line.strip():
                continue
            item = json.loads(line)
            uid = int(item['uid'])
            if uid in expected and not item.get('error'):
                details[uid] = item
    pending = [item for item in items if int(item['uid']) not in details]
    print(json.dumps({'expected': len(expected), 'resumed': len(details), 'pending': len(pending)}), flush=True)
    completed = 0
    with CHECKPOINT.open('a', encoding='utf-8') as checkpoint:
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
            futures = {executor.submit(fetch, item): int(item['uid']) for item in pending}
            for future in concurrent.futures.as_completed(futures):
                uid = futures[future]
                try:
                    item = future.result()
                except Exception as error:
                    item = {'uid': uid, 'error': str(error)}
                checkpoint.write(json.dumps(item, ensure_ascii=False) + '\n')
                checkpoint.flush()
                if not item.get('error'):
                    details[uid] = item
                completed += 1
                if completed % 25 == 0 or completed == len(pending) or item.get('error'):
                    print(json.dumps({'processed': completed, 'valid': len(details), 'latestUid': uid, 'error': item.get('error')}), flush=True)
    ordered = [details[uid] for uid in [int(item['uid']) for item in items] if uid in details]
    errors = sorted(expected - set(details))
    result = {
        'fetchedAt': dt.datetime.now(dt.timezone.utc).isoformat(),
        'count': len(ordered),
        'details': ordered,
        'errors': errors
    }
    FINAL.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'done': len(ordered), 'errors': len(errors), 'errorUids': errors, 'file': str(FINAL)}), flush=True)
    if errors or len(ordered) != len(expected):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
