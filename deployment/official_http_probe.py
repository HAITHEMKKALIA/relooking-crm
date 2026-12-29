import os
from pathlib import Path
import requests
from bs4 import BeautifulSoup

base = 'https://belvedere.crm.easy-beaute.com'
out = Path(__file__).resolve().parent / 'official-invoices'
login = os.environ['OFFICIAL_LOGIN']
password = os.environ['OFFICIAL_PASSWORD']
session = requests.Session()
session.headers['User-Agent'] = 'Mozilla/5.0 RelookingInvoiceReadonlySync/1.0'
response = session.post(base + '/admin/authenticate/login', data={'login': login, 'passwd': password, 'submit': 'Connexion'}, timeout=30)
response.raise_for_status()
if 'id="passwd"' in response.text:
    raise RuntimeError('Authentification officielle refusée')
response = session.get(base + '/billing/index?start=01%2F01%2F2021&end=31%2F12%2F2026', timeout=60)
response.raise_for_status()
if 'id="passwd"' in response.text:
    raise RuntimeError('Session officielle absente sur la liste des factures')
(out / 'official-billing-list.html').write_text(response.text, encoding='utf-8')
soup = BeautifulSoup(response.text, 'html.parser')
links = []
for anchor in soup.select('a[href]'):
    href = anchor.get('href', '')
    if 'billing' in href.lower() and href not in links:
        links.append(href)
detail = session.get(base + '/billing/index/see/id/930', timeout=60)
detail.raise_for_status()
(out / 'official-invoice-930.html').write_text(detail.text, encoding='utf-8')
detail_soup = BeautifulSoup(detail.text, 'html.parser')
tables = [[cell.get_text(' ', strip=True) for cell in row.select('th,td')] for row in detail_soup.select('table tr')]
print({'url': response.url, 'title': soup.title.get_text(strip=True) if soup.title else '', 'billingLinks': len(links), 'samples': links[:12], 'detailTables': [table for table in tables if table][:20]})
