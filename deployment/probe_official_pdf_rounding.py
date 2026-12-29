import io
import json
import os
import re
from pathlib import Path
import requests
from pypdf import PdfReader

base = 'https://belvedere.crm.easy-beaute.com'
out = Path(__file__).resolve().parent / 'official-invoices'
session = requests.Session()
response = session.post(base + '/admin/authenticate/login', data={'login': os.environ['OFFICIAL_LOGIN'], 'passwd': os.environ['OFFICIAL_PASSWORD'], 'submit': 'Connexion'}, timeout=30)
response.raise_for_status()
results = []
for uid in (930, 944, 939, 1):
    response = session.get(base + f'/billing/builder/pdf/process/{uid}', timeout=60)
    response.raise_for_status()
    if not response.content.startswith(b'%PDF'):
        raise RuntimeError(f'UID {uid}: réponse non PDF')
    path = out / f'official-invoice-uid-{uid}.pdf'
    path.write_bytes(response.content)
    text = '\n'.join(page.extract_text() or '' for page in PdfReader(io.BytesIO(response.content)).pages)
    (out / f'official-invoice-uid-{uid}.txt').write_text(text, encoding='utf-8')
    lines = [re.sub(r'\s+', ' ', line).strip() for line in text.splitlines() if line.strip()]
    indices = [index for index, line in enumerate(lines) if 'Total Tva' in line]
    values = [lines[index:index + 3] for index in indices]
    results.append({'uid': uid, 'bytes': len(response.content), 'totalTva': values})
print(json.dumps(results, ensure_ascii=False, indent=2))
