import json
from pathlib import Path

import requests
from sync_planning_25_26_30 import BASE, login

ROOT = Path(__file__).resolve().parents[1] / "qa" / "planning-cures-audit"
SOURCE = ROOT / "original-2026-12-29_2027-01-04.json"
DATES = ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"]


def get_day(headers, day):
    response = requests.get(BASE + "/api/business/appointments", params={"from": day, "to": day}, headers=headers, timeout=120)
    response.raise_for_status()
    return response.json().get("items", [])


def main():
    headers = login()
    items = json.loads(SOURCE.read_text(encoding="utf-8"))["items"]
    # Rokbeni Mahdi possède déjà une fiche locale orthographiée ROKBANI : reprise séparée sur cette fiche, sans doublon client.
    sync_items = [item for item in items if item["officialEventId"] != 13994]
    before = {day: get_day(headers, day) for day in DATES}
    cash_before = requests.get(BASE + "/api/business/cash/summary", headers=headers, timeout=60).json()
    (ROOT / "before-next-week-backend.json").write_text(json.dumps({"appointments": before, "cash": cash_before}, ensure_ascii=False, indent=2), encoding="utf-8")

    response = requests.post(BASE + "/api/business/appointments/official-sync", headers=headers, json={"items": sync_items, "finalize": False, "expectedCount": None}, timeout=240)
    payload = response.json()
    (ROOT / "next-week-sync-response.json").write_text(json.dumps({"status": response.status_code, "response": payload}, ensure_ascii=False, indent=2), encoding="utf-8")
    if response.status_code >= 400:
        print(json.dumps({"status": response.status_code, "response": payload}, ensure_ascii=False, indent=2))
        response.raise_for_status()
    after = {day: get_day(headers, day) for day in DATES}
    cash_after = requests.get(BASE + "/api/business/cash/summary", headers=headers, timeout=60).json()

    for item in sync_items:
        matches = [row for row in after[item["date"]] if int(row.get("official_event_id") or 0) == item["officialEventId"]]
        assert len(matches) == 1, (item["officialEventId"], len(matches))
        row = matches[0]
        assert str(row["starts_at"])[:16] == item["date"] + " " + item["startTime"]
        assert str(row["ends_at"])[:16] == item["date"] + " " + item["endTime"]
        assert row["room"] == item["room"]
        assert row["status"] == item["status"]
        assert (row.get("employee_name") or "") == item["employee"]
    assert cash_before == cash_after, "La trésorerie ne doit pas changer"

    report = {
        "status": "CONFORME_BACKEND",
        "response": payload,
        "counts": {day: len(rows) for day, rows in after.items()},
        "eventIds": {day: sorted(int(row["official_event_id"]) for row in rows if row.get("official_event_id") is not None) for day, rows in after.items()},
        "cashUnchanged": True,
        "appointments": after,
    }
    (ROOT / "next-week-backend-result.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: report[key] for key in ("status", "response", "counts", "eventIds", "cashUnchanged")}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
