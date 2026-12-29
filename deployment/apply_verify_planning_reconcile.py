import json
from pathlib import Path

import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
ROOT = Path(__file__).resolve().parent / 'planning-25-26-20261226'

def main():
    auth = requests.post(BASE + '/api/auth/login', json={'login': 'Fat', 'password': 'Fat101181'}, timeout=30)
    auth.raise_for_status()
    h = {'Authorization': 'Bearer ' + auth.json()['token'], 'Content-Type': 'application/json'}
    anon = requests.post(BASE + '/api/business/appointments/official-reconcile', json={}, timeout=30)
    assert anon.status_code == 401, anon.status_code
    preflight = requests.options(BASE + '/api/business/appointments/official-reconcile', headers={
        'Origin': 'https://sfwoy3gc7xxme.kimi.page',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,authorization',
    }, timeout=30)
    assert preflight.status_code in (200, 204), preflight.status_code
    assert preflight.headers.get('Access-Control-Allow-Origin') == 'https://sfwoy3gc7xxme.kimi.page', dict(preflight.headers)

    cash_before = requests.get(BASE + '/api/business/cash/summary', headers=h, timeout=60).json()
    body = json.loads((ROOT / 'reconcile-26-request.json').read_text(encoding='utf-8'))
    response = requests.post(BASE + '/api/business/appointments/official-reconcile', headers=h, json=body, timeout=240)
    try:
        payload = response.json()
    except Exception:
        payload = {'text': response.text[:2000]}
    response.raise_for_status()

    days = {}
    for day in ('2026-12-25', '2026-12-26', '2026-12-30'):
        r = requests.get(BASE + '/api/business/appointments', params={'from': day, 'to': day}, headers=h, timeout=120)
        r.raise_for_status()
        days[day] = r.json().get('items', [])
    cash_after = requests.get(BASE + '/api/business/cash/summary', headers=h, timeout=60).json()
    ids = {day: sorted(int(x['official_event_id']) for x in rows if x.get('official_event_id') is not None) for day, rows in days.items()}
    expected = {
        '2026-12-25': [13908, 13919, 13932, 13939, 13963, 13964, 13965, 13967, 13975],
        '2026-12-26': [13922, 13923, 13934],
    }
    assert len(days['2026-12-25']) == 9 and ids['2026-12-25'] == expected['2026-12-25'], ids
    assert len(days['2026-12-26']) == 3 and ids['2026-12-26'] == expected['2026-12-26'], ids
    assert 13925 in ids['2026-12-30'], ids
    assert cash_before == cash_after, (cash_before, cash_after)
    assert set(payload.get('removedOfficialEventIds', [])) <= {13925, 13926}, payload

    sync_items = json.loads((ROOT / 'sync-items.json').read_text(encoding='utf-8'))['items']
    for item in sync_items:
        day = item['date']
        found = [x for x in days[day] if int(x.get('official_event_id') or 0) == item['officialEventId']]
        assert len(found) == 1
        row = found[0]
        assert str(row['starts_at'])[:16] == day + ' ' + item['startTime']
        assert str(row['ends_at'])[:16] == day + ' ' + item['endTime']
        assert row['room'] == item['room']
        assert row['status'] == item['status']
        assert (row['employee_name'] or '') == item['employee']

    report = {'status': 'CONFORME_BACKEND', 'anonymousStatus': anon.status_code, 'preflightStatus': preflight.status_code, 'reconcileResponse': payload, 'removedOfficialEventIds': payload.get('removedOfficialEventIds'), 'counts': {k: len(v) for k, v in days.items()}, 'officialEventIds': ids, 'cashUnchanged': True, 'cashSummary': cash_after}
    (ROOT / 'reconcile-verification.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))

if __name__ == '__main__':
    main()
