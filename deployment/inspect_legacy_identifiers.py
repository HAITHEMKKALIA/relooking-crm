import json
from pathlib import Path

path = Path(__file__).resolve().parent.parent / 'source' / 'relookingcrm-selecteur-couleur' / 'data' / 'official-db.json'
data = json.loads(path.read_text(encoding='utf-8'))
print(json.dumps({'keys': list(data), 'counts': {key: len(value) if isinstance(value, (list, dict)) else type(value).__name__ for key, value in data.items()}}, ensure_ascii=False, indent=2))
for key in ('CL', 'RDV'):
    rows = data.get(key, [])
    print(json.dumps({'key': key, 'first': rows[0] if rows else None, 'lengths': sorted({len(row) for row in rows if isinstance(row, list)})}, ensure_ascii=False, indent=2))
rdv = [(index + 1, row) for index, row in enumerate(data.get('RDV', [])) if len(row) > 5 and str(row[4]).upper() == 'ABESS']
print(json.dumps({'abessRdvCount': len(rdv), 'abessFirst': rdv[:3], 'abessLast': rdv[-5:]}, ensure_ascii=False, indent=2))
