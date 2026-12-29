import datetime as dt
import json

from extract_official_clients import OUT, fetch_client
from extract_official_client_orders import parse_orders
from extract_official_clients import get

UIDS = [1160, 996, 962, 775, 728, 672, 368, 158, 39]
clients = []
for uid in UIDS:
    detail = fetch_client({'officialUid': uid, 'kind': '', 'civility': '', 'lastName': '', 'firstName': '', 'origin': '', 'location': '', 'phoneListing': '', 'smsListing': '', 'newsletterListing': '', 'page': None})
    if detail.get('error'):
        raise RuntimeError(f'Extraction client supplémentaire {uid}: {detail["error"]}')
    orders = parse_orders(get(f'/account/order/index/id/{uid}'), uid)
    detail['orderTab'] = orders
    clients.append(detail)
    print(json.dumps({'officialUid': uid, 'name': detail['lastName'] + ' ' + detail['firstName'], 'phone': detail.get('phone'), 'mobile': detail.get('mobile'), 'appointments': len(detail['appointments']), 'invoices': [row['officialUid'] for row in orders['invoices']]}, ensure_ascii=False), flush=True)
result = {'fetchedAt': dt.datetime.now(dt.timezone.utc).isoformat(), 'count': len(clients), 'clients': clients, 'errors': []}
(OUT / 'client-supplements.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
