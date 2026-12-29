import datetime
import json
from pathlib import Path

import requests

from compare_official_update_20261225 import parse_official

BASE = 'https://3oldpput6j5ns.kimi.place'
ROOT = Path(__file__).resolve().parent / 'planning-25-26-20261226'
ROOT.mkdir(exist_ok=True)

def login():
    r = requests.post(BASE + '/api/auth/login', json={'login': 'Fat', 'password': 'Fat101181'}, timeout=30)
    r.raise_for_status()
    return {'Authorization': 'Bearer ' + r.json()['token'], 'Content-Type': 'application/json'}

def get_day(h, day):
    r = requests.get(BASE + '/api/business/appointments', params={'from': day, 'to': day}, headers=h, timeout=120)
    r.raise_for_status()
    return r.json().get('items', [])

def main():
    h = login()
    raw = json.loads((Path(__file__).resolve().parents[1] / 'qa/reports/official-list-current-25-26-browser.json').read_text(encoding='utf-8'))
    current = {day: get_day(h, day) for day in ('2026-12-25', '2026-12-26', '2026-12-30')}
    by_event = {int(r['official_event_id']): r for rows in current.values() for r in rows if r.get('official_event_id') is not None}
    rows = list(raw['byDate']['25/12/2026']) + list(raw['byDate']['26/12/2026']) + list(raw['moved'])
    items = [parse_official(row, by_event) for row in rows]
    (ROOT / 'sync-items.json').write_text(json.dumps({'items': items}, ensure_ascii=False, indent=2), encoding='utf-8')
    r = requests.post(BASE + '/api/business/appointments/official-sync', headers=h, json={'items': items, 'finalize': False, 'expectedCount': None}, timeout=240)
    body = r.json()
    after = {day: get_day(h, day) for day in ('2026-12-25', '2026-12-26', '2026-12-30')}
    result = {'status': r.status_code, 'response': body, 'afterCounts': {k: len(v) for k, v in after.items()}, 'eventIds': {k: sorted(int(x['official_event_id']) for x in v if x.get('official_event_id') is not None) for k, v in after.items()}, 'after': after}
    (ROOT / 'pre-reconcile-result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: result[k] for k in ('status', 'response', 'afterCounts', 'eventIds')}, ensure_ascii=False, indent=2))
    r.raise_for_status()
    assert result['eventIds']['2026-12-25'] == [13908, 13919, 13932, 13939, 13963, 13964, 13965, 13967, 13975]
    assert 13925 in result['eventIds']['2026-12-30']
    for item in items:
        day = item['date']
        found = [x for x in after[day] if int(x.get('official_event_id') or 0) == item['officialEventId']]
        assert len(found) == 1, (item['officialEventId'], len(found))
        row = found[0]
        assert str(row['starts_at'])[:16] == day + ' ' + item['startTime'], (item['officialEventId'], row['starts_at'])
        assert str(row['ends_at'])[:16] == day + ' ' + item['endTime'], (item['officialEventId'], row['ends_at'])
        assert row['room'] == item['room'], (item['officialEventId'], row['room'], item['room'])
        assert row['status'] == item['status'], (item['officialEventId'], row['status'], item['status'])

if __name__ == '__main__':
    main()
