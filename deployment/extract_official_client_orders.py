import concurrent.futures
import datetime as dt
import json
import re
import time

from bs4 import BeautifulSoup

from extract_official_clients import OUT, LISTING, clean, get, money, panel_title, table_rows

CHECKPOINT = OUT / 'client-orders.jsonl'
FINAL = OUT / 'client-orders.json'


def parse_orders(html, client_uid):
    soup = BeautifulSoup(html, 'html.parser')
    table = next((table for table in soup.select('table') if all(label in clean(table.get_text(' ', strip=True)) for label in ('Ref', 'Article', 'Total TTC', 'Reste à payer'))), None)
    if not table:
        raise RuntimeError(f'Table factures absente pour client {client_uid}')
    result = []
    for row in table_rows(table):
        cells = row['cells']
        if len(cells) != 9 or cells[1] == 'Date':
            continue
        invoice_link = next((link for link in row['links'] if '/billing/index/see/id/' in (link.get('href') or '')), None)
        if not invoice_link:
            raise RuntimeError(f'Lien facture absent pour client {client_uid}, réf {cells[2]}')
        match = re.search(r'/see/id/(\d+)', invoice_link['href'])
        result.append({
            'officialUid': int(match.group(1)), 'number': cells[2], 'status': invoice_link.get('title') or cells[0],
            'date': cells[1], 'employee': cells[3], 'articles': cells[4], 'total': money(cells[5]),
            'remaining': money(cells[6]), 'comment': clean(re.sub(r'\s+Modifier$', '', cells[7])),
            'detailUrl': invoice_link['href'],
        })
    return {'clientOfficialUid': client_uid, 'title': panel_title(table), 'invoices': result}


def fetch(item):
    uid = int(item['officialUid'])
    error = None
    for attempt in range(3):
        try:
            return parse_orders(get(f'/account/order/index/id/{uid}'), uid)
        except Exception as exception:
            error = str(exception)
            time.sleep(1.5 * (attempt + 1))
    return {'clientOfficialUid': uid, 'error': error}


def main():
    items = json.loads(LISTING.read_text(encoding='utf-8'))['rows']
    expected = {int(item['officialUid']) for item in items}
    details = {}
    if CHECKPOINT.exists():
        for line in CHECKPOINT.read_text(encoding='utf-8').splitlines():
            if line.strip():
                item = json.loads(line)
                uid = int(item['clientOfficialUid'])
                if uid in expected and not item.get('error'):
                    details[uid] = item
    pending = [item for item in items if int(item['officialUid']) not in details]
    print(json.dumps({'expected': len(expected), 'resumed': len(details), 'pending': len(pending)}), flush=True)
    completed = 0
    with CHECKPOINT.open('a', encoding='utf-8') as checkpoint:
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            futures = {executor.submit(fetch, item): int(item['officialUid']) for item in pending}
            for future in concurrent.futures.as_completed(futures):
                uid = futures[future]
                try:
                    item = future.result()
                except Exception as exception:
                    item = {'clientOfficialUid': uid, 'error': str(exception)}
                checkpoint.write(json.dumps(item, ensure_ascii=False) + '\n')
                checkpoint.flush()
                if not item.get('error'):
                    details[uid] = item
                completed += 1
                if completed % 25 == 0 or completed == len(pending) or item.get('error'):
                    print(json.dumps({'processed': completed, 'valid': len(details), 'latestUid': uid, 'error': item.get('error')}), flush=True)
    ordered = [details[uid] for uid in [int(item['officialUid']) for item in items] if uid in details]
    errors = sorted(expected - set(details))
    result = {'fetchedAt': dt.datetime.now(dt.timezone.utc).isoformat(), 'count': len(ordered), 'clients': ordered, 'errors': errors}
    FINAL.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'done': len(ordered), 'invoiceLinks': sum(len(item['invoices']) for item in ordered), 'uniqueInvoiceUids': len({invoice['officialUid'] for item in ordered for invoice in item['invoices']}), 'errors': errors}), flush=True)
    if errors or len(ordered) != len(expected):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
