import json
import re
from pathlib import Path

from bs4 import BeautifulSoup

from extract_official_invoice_details import BASE, session

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'official-clients'
orders = json.loads((OUT / 'client-orders.json').read_text(encoding='utf-8'))
invoices = json.loads((ROOT / 'official-invoices' / 'normalized-invoices.json').read_text(encoding='utf-8'))['invoices']
linked = {int(invoice['officialUid']) for client in orders['clients'] for invoice in client['invoices']}
missing = [invoice for invoice in invoices if int(invoice['officialUid']) not in linked]
results = []
for invoice in missing:
    uid = int(invoice['officialUid'])
    response = session().get(BASE + f'/billing/index/see/id/{uid}', timeout=60)
    response.raise_for_status()
    soup = BeautifulSoup(response.text, 'html.parser')
    links = []
    for anchor in soup.select('a[href]'):
        href = anchor.get('href') or ''
        if re.search(r'/(?:account/)?user/|/client/', href, re.I):
            links.append({'href': href, 'text': ' '.join(anchor.get_text(' ', strip=True).split())})
    fields = []
    for field in soup.select('input[name], select[name]'):
        name = field.get('name') or ''
        if re.search(r'user|client', name, re.I):
            fields.append({'name': name, 'value': field.get('value')})
    user_ids = sorted({int(match) for link in links for match in re.findall(r'/user/edit/id/(\d+)', link['href'])})
    results.append({'officialUid': uid, 'number': invoice['number'], 'displayName': invoice['client'].get('displayName'), 'listingClientOfficialId': invoice['client'].get('officialId'), 'detailClientOfficialIds': user_ids, 'clientLinks': links, 'clientFields': fields})
    print(json.dumps(results[-1], ensure_ascii=False), flush=True)
(OUT / 'unlinked-invoice-client-probes.json').write_text(json.dumps({'count': len(results), 'invoices': results}, ensure_ascii=False, indent=2), encoding='utf-8')
