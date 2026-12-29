import importlib.util
import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'official-update-20261223-24'
spec = importlib.util.spec_from_file_location('client_extract', ROOT / 'extract_official_clients.py')
extract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(extract)

rows = []
expected = None
for page in range(1, 30):
    html = extract.get(f'/account/user/index?page={page}&per=100')
    soup = extract.BeautifulSoup(html, 'html.parser')
    text = extract.clean(soup.get_text(' ', strip=True))
    match = re.search(r'(?<![\d/])(\d{1,4})\s+clients?\s+au\s+total', text, re.I)
    if match:
        expected = int(match.group(1))
    table = next((table for table in soup.select('table') if 'Civilité' in extract.clean(table.get_text(' ', strip=True)) and 'Newsletter' in extract.clean(table.get_text(' ', strip=True))), None)
    if table is None:
        raise RuntimeError(f'Table clients absente page {page}')
    page_rows = []
    for tr in table.select('tr'):
        cells = tr.find_all(['th', 'td'], recursive=False)
        if len(cells) != 10 or extract.clean(cells[0].get_text(' ', strip=True)) == 'Status':
            continue
        anchor = tr.select_one('a[href*="/account/user/edit/id/"]')
        if not anchor:
            continue
        uid_match = re.search(r'/edit/id/(\d+)', anchor.get('href', ''))
        if not uid_match:
            continue
        values = [extract.clean(cell.get_text(' ', strip=True)) for cell in cells]
        page_rows.append({'officialUid': int(uid_match.group(1)), 'kind': values[0], 'civility': values[1], 'lastName': values[2], 'firstName': values[3], 'origin': values[4], 'location': values[5], 'phoneListing': values[6], 'page': page})
    rows.extend(page_rows)
    print(json.dumps({'page': page, 'rows': len(rows), 'expected': expected}), flush=True)
    if not page_rows or (expected is not None and len(rows) >= expected):
        break
unique = {int(row['officialUid']): row for row in rows}
if expected is None or len(rows) != expected or len(unique) != expected:
    raise RuntimeError(f'Liste officielle incomplète : {len(rows)} lignes, {len(unique)} UID, attendu {expected}')

before = json.loads((OUT / 'dev-clients-before.json').read_text(encoding='utf-8'))['clients']
dev_by_uid = {int(row['official_uid']): row for row in before if row.get('official_uid') is not None}
report = {'officialCount': expected, 'devOfficialUidCount': len(dev_by_uid), 'missingInDev': [], 'extraOfficialUidsInDev': sorted(set(dev_by_uid) - set(unique)), 'identityDifferences': []}
for uid, official in unique.items():
    local = dev_by_uid.get(uid)
    if not local:
        report['missingInDev'].append(uid)
        continue
    fields = [('kind', 'kind'), ('civility', 'civility'), ('lastName', 'last_name'), ('firstName', 'first_name')]
    diff = [{'field': left, 'official': official[left], 'dev': local.get(right)} for left, right in fields if extract.clean(official[left]).casefold() != extract.clean(local.get(right)).casefold()]
    if diff:
        report['identityDifferences'].append({'officialUid': uid, 'differences': diff})
(OUT / 'official-client-list.json').write_text(json.dumps({'count': expected, 'rows': list(unique.values())}, ensure_ascii=False, indent=2), encoding='utf-8')
(OUT / 'client-comparison-before.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)
