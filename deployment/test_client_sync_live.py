import datetime as dt
import json
import os
from pathlib import Path

import requests

BASE = 'https://3oldpput6j5ns.kimi.place'
OUT = Path(__file__).resolve().parent / 'official-clients'
MARKER = 'TEST-CLIENT-SYNC-' + dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
CLIENT_UID = 900000000001
EVENT_UID = 900000000001
REPORT = {'marker': MARKER, 'steps': [], 'cleaned': False}
session = requests.Session()
client_id = None


def record(name, response=None, **extra):
    step = {'name': name, **extra}
    if response is not None:
        step['status'] = response.status_code
        try:
            step['response'] = response.json()
        except Exception:
            step['response'] = response.text[:500]
    REPORT['steps'].append(step)
    print(json.dumps(step, ensure_ascii=False), flush=True)


def request(method, url, expected, **kwargs):
    response = session.request(method, BASE + url, timeout=120, **kwargs)
    expected_statuses = expected if isinstance(expected, (tuple, list, set)) else (expected,)
    if response.status_code not in expected_statuses:
        record('unexpected_response', response, method=method, url=url, expected=expected)
        raise RuntimeError(f'{method} {url}: attendu {expected}, obtenu {response.status_code}')
    return response


def client_item():
    return {
        'officialUid': CLIENT_UID, 'legacySourceRef': None, 'matchExistingId': None,
        'kind': 'Client', 'civility': 'Mme', 'lastName': MARKER, 'firstName': 'Synthétique',
        'email': 'test@example.invalid', 'phone': '00000000', 'mobile': '00000000',
        'mobileCountryCode': '216', 'mobileTerritory': {'id': 'TN', 'label': 'Tunisie'},
        'otherPhone': '', 'origin': {'id': '0', 'label': 'Test'}, 'address': 'Adresse synthétique',
        'postalCode': '1000', 'city': 'Tunis', 'country': 'TUNISIE',
        'ageRange': {'id': '0', 'label': 'Non définit'}, 'birthday': '',
        'reliability': {'value': '0', 'label': 'Non défini'},
        'vaccination': {'value': '0', 'label': 'Non défini'}, 'satisfaction': 0,
        'accountingCode': '', 'constraint': '', 'loyaltyPoints': 0,
        'employee': {'id': '0', 'label': ''}, 'comments': MARKER,
        'smsAccepted': False, 'newsletterAccepted': False, 'totalRevenueCollected': 0,
        'exchanges': [], 'followup': {}, 'statistics': {'title': 'Statistiques 2026', 'items': []},
        'invoiceOfficialUids': []
    }


def appointment_item(service_name, session_index):
    return {
        'officialEventId': EVENT_UID, 'legacySourceRef': None, 'clientOfficialUid': CLIENT_UID,
        'service': service_name, 'employee': 'Employé Test', 'date': '2026-12-24',
        'startTime': '10:00', 'endTime': '11:00', 'status': 'Présent', 'room': 'Cabine Test',
        'comment': MARKER, 'sessionIndex': session_index, 'sessionTotal': 20,
        'invoiceOfficialUid': None, 'invoiceNumber': None,
        'officialPayload': {'billingState': '', 'subscriptionId': None, 'activityId': None, 'rawCells': []}
    }


def official_client():
    items = request('GET', '/api/business/clients?limit=100&offset=0', 200).json().get('items', [])
    found = next((item for item in items if int(item.get('official_uid') or 0) == CLIENT_UID), None)
    if found:
        return found
    for offset in range(100, 5000, 100):
        items = request('GET', f'/api/business/clients?limit=100&offset={offset}', 200).json().get('items', [])
        found = next((item for item in items if int(item.get('official_uid') or 0) == CLIENT_UID), None)
        if found:
            return found
        if len(items) < 100:
            break
    return None


def all_clients():
    rows = []
    for offset in range(0, 5000, 100):
        items = request('GET', f'/api/business/clients?limit=100&offset={offset}', 200).json().get('items', [])
        rows.extend(items)
        if len(items) < 100:
            break
    return rows


def cleanup():
    global client_id
    if not client_id:
        return
    response = session.delete(BASE + '/api/business/test-data/' + MARKER, timeout=120)
    record('cleanup', response)
    response.raise_for_status()
    if official_client() is not None:
        raise RuntimeError('Le client synthétique existe encore après nettoyage')
    rows = request('GET', '/api/business/appointments', 200).json().get('items', [])
    if any(int(row.get('official_event_id') or 0) == EVENT_UID for row in rows):
        raise RuntimeError('Le rendez-vous synthétique existe encore après nettoyage')
    REPORT['cleaned'] = True
    record('cleanup_verified')


try:
    unauthorized = requests.post(BASE + '/api/business/clients/official-sync', json={'items': []}, timeout=30)
    if unauthorized.status_code != 401:
        raise RuntimeError(f'Import anonyme : attendu 401, obtenu {unauthorized.status_code}')
    record('anonymous_import_rejected', status=unauthorized.status_code)

    preflight = requests.options(BASE + '/api/business/clients/official-sync', headers={
        'Origin': 'https://sfwoy3gc7xxme.kimi.page',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type'
    }, timeout=30)
    if preflight.status_code not in (200, 204) or preflight.headers.get('Access-Control-Allow-Origin') != 'https://sfwoy3gc7xxme.kimi.page':
        raise RuntimeError(f'Prévol CORS invalide : {preflight.status_code}, origin={preflight.headers.get("Access-Control-Allow-Origin")}')
    record('cors_preflight_verified', status=preflight.status_code)

    auth = session.post(BASE + '/api/auth/login', json={'login': os.environ['RELOOKING_LOGIN'], 'password': os.environ['RELOOKING_PASSWORD']}, timeout=30)
    auth.raise_for_status()
    token = auth.json().get('token')
    if not token:
        raise RuntimeError('Jeton administrateur absent')
    session.headers['Authorization'] = 'Bearer ' + token
    live_clients = all_clients()
    live_ids = [int(row['id']) for row in live_clients]
    if len(live_ids) != len(set(live_ids)):
        raise RuntimeError('La pagination clients retourne encore un ID en double')
    if live_ids.count(892) != 1 or live_ids.count(893) != 1:
        raise RuntimeError('La pagination stable ne retourne pas exactement une fois les IDs 892 et 893')
    if sum(str(row.get('source_ref') or '') == 'CL:893' for row in live_clients) != 1:
        raise RuntimeError('La référence CL:893 est absente ou dupliquée dans la pagination')
    record('stable_client_pagination_verified', count=len(live_clients))
    cash_baseline = request('GET', '/api/business/cash/summary', 200).json()
    services = request('GET', '/api/business/services', 200).json().get('items', [])
    if not services:
        raise RuntimeError('Aucune prestation existante disponible pour le test synthétique')
    service_name = services[0]['name']

    first = request('POST', '/api/business/clients/official-sync', 201, json={'items': [client_item()], 'finalize': False, 'expectedCount': None}).json()
    record('client_created', payload=first)
    second = request('POST', '/api/business/clients/official-sync', 201, json={'items': [client_item()], 'finalize': False, 'expectedCount': None}).json()
    if second.get('created') != 0:
        raise RuntimeError('La seconde importation a créé un doublon client')
    record('client_import_idempotent', payload=second)
    client = official_client()
    if not client:
        raise RuntimeError('Client synthétique absent après import')
    client_id = client['id']
    if int(client.get('satisfaction') or 0) != 0 or client.get('sms_accepted') not in (0, False, '0') or client.get('newsletter_accepted') not in (0, False, '0'):
        raise RuntimeError('Les valeurs officielles zéro/false ne sont pas conservées')
    if client.get('other_phone') != '' or client.get('accounting_code') != '' or client.get('constraint_text') != '':
        raise RuntimeError('Les chaînes vides officielles ne sont pas conservées')
    if float(client.get('loyalty_points') or 0) != 0 or float(client.get('total_revenue_collected') or 0) != 0:
        raise RuntimeError('Les valeurs numériques zéro ne sont pas conservées')
    detail = request('GET', f'/api/business/clients/{client_id}', 200).json()
    detail_client = detail.get('client', detail)
    if int(detail_client.get('official_uid') or 0) != CLIENT_UID:
        raise RuntimeError('Le détail client ne retourne pas le bon UID officiel')
    history = request('GET', f'/api/business/clients/{client_id}/history', 200).json()
    if history.get('client', {}).get('official_payload') is None and history.get('client', {}).get('official_payload_json') is None:
        raise RuntimeError('Payload officiel absent de la fiche synthétique')
    if float(history.get('officialRevenueCollected') or 0) != 0:
        raise RuntimeError('Le CA officiel zéro n’est pas conservé dans l’historique')
    record('client_read_back', id=client_id)

    request('POST', '/api/business/appointments/official-sync', 201, json={'items': [appointment_item(service_name, 2)], 'finalize': False, 'expectedCount': None})
    request('POST', '/api/business/appointments/official-sync', 201, json={'items': [appointment_item(service_name, 2)], 'finalize': False, 'expectedCount': None})
    history = request('GET', f'/api/business/clients/{client_id}/history', 200).json()
    matches = [row for row in history.get('appointments', []) if int(row.get('official_event_id') or 0) == EVENT_UID]
    if len(matches) != 1 or int(matches[0].get('session_index') or 0) != 2 or int(matches[0].get('session_total') or 0) != 20:
        raise RuntimeError('Compteur 2/20 incorrect ou rendez-vous dupliqué')
    record('appointment_2_of_20_verified')

    request('POST', '/api/business/appointments/official-sync', 201, json={'items': [appointment_item(service_name, None)], 'finalize': False, 'expectedCount': None})
    history = request('GET', f'/api/business/clients/{client_id}/history', 200).json()
    matches = [row for row in history.get('appointments', []) if int(row.get('official_event_id') or 0) == EVENT_UID]
    if len(matches) != 1 or matches[0].get('session_index') is not None or int(matches[0].get('session_total') or 0) != 20:
        raise RuntimeError('Compteur nc/20 incorrect')
    record('appointment_nc_of_20_verified')

    invalid = appointment_item(service_name, 1)
    invalid['officialEventId'] = EVENT_UID + 1
    invalid['clientOfficialUid'] = CLIENT_UID + 999
    request('POST', '/api/business/appointments/official-sync', (400, 409), json={'items': [invalid], 'finalize': False, 'expectedCount': None})
    appointment_rows = request('GET', '/api/business/appointments', 200).json().get('items', [])
    if any(int(row.get('official_event_id') or 0) == EVENT_UID + 1 for row in appointment_rows):
        raise RuntimeError('Le rendez-vous invalide a été persisté malgré le rejet du lot')
    record('unknown_official_client_rejected_and_rolled_back')
except Exception as error:
    REPORT['error'] = str(error)
    print(json.dumps({'error': REPORT['error']}, ensure_ascii=False), flush=True)
finally:
    try:
        if not client_id and 'Authorization' in session.headers:
            lingering_client = official_client()
            client_id = lingering_client['id'] if lingering_client else None
        if client_id:
            cleanup()
        if 'cash_baseline' in locals():
            cash_after = request('GET', '/api/business/cash/summary', 200).json()
            REPORT['cashReturnedToBaseline'] = cash_baseline == cash_after
            record('cash_baseline_verified', unchanged=REPORT['cashReturnedToBaseline'])
    except Exception as cleanup_error:
        REPORT['cleanupError'] = str(cleanup_error)
        print(json.dumps({'cleanupError': REPORT['cleanupError']}, ensure_ascii=False), flush=True)
    OUT.mkdir(exist_ok=True)
    (OUT / 'client-sync-test-report.json').write_text(json.dumps(REPORT, ensure_ascii=False, indent=2), encoding='utf-8')

if REPORT.get('error') or REPORT.get('cleanupError') or not REPORT['cleaned'] or not REPORT.get('cashReturnedToBaseline'):
    raise SystemExit(1)
print(json.dumps({'ok': True, 'marker': MARKER, 'cleaned': True, 'cashReturnedToBaseline': True}), flush=True)
