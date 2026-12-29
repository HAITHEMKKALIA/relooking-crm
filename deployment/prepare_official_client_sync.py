import collections
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'deployment' / 'official-clients'
LEGACY = ROOT / 'source' / 'relookingcrm-selecteur-couleur' / 'data' / 'official-db.json'
INVOICES = ROOT / 'deployment' / 'official-invoices' / 'normalized-invoices.json'


def norm(value):
    return re.sub(r'\s+', ' ', str(value or '').strip().lower())


def phone(value):
    return re.sub(r'\D', '', str(value or ''))


def main():
    source = json.loads((OUT / 'client-details.json').read_text(encoding='utf-8'))
    orders = json.loads((OUT / 'client-orders.json').read_text(encoding='utf-8'))
    dev = json.loads((OUT / 'dev-before.json').read_text(encoding='utf-8'))
    legacy = json.loads(LEGACY.read_text(encoding='utf-8'))
    normalized_invoices = json.loads(INVOICES.read_text(encoding='utf-8'))['invoices']
    supplements = json.loads((OUT / 'client-supplements.json').read_text(encoding='utf-8'))
    probes = json.loads((OUT / 'unlinked-invoice-client-probes.json').read_text(encoding='utf-8'))
    if source['count'] != 1060 or source.get('errors'):
        raise RuntimeError('Extraction clients non exhaustive')
    if orders['count'] != 1060 or orders.get('errors'):
        raise RuntimeError('Extraction factures clients non exhaustive')

    order_map = {int(item['clientOfficialUid']): item['invoices'] for item in orders['clients']}
    invoice_numbers = {int(item['officialUid']): str(item['number']) for item in normalized_invoices}
    source_by_uid = {int(item['officialUid']): item for item in source['clients']}
    supplement_by_uid = {int(item['officialUid']): item for item in supplements['clients']}
    probe_by_invoice = {int(item['officialUid']): item for item in probes['invoices']}
    dev_invoice_by_uid = {int(str(item['source_ref'])[4:]): item for item in dev['invoices'] if str(item.get('source_ref') or '').startswith('OFF:')}
    dev_client_by_id = {int(item['id']): item for item in dev['clients']}
    dev_clients = []
    seen_client_ids = set()
    for row in dev['clients']:
        if int(row['id']) in seen_client_ids:
            continue
        seen_client_ids.add(int(row['id']))
        dev_clients.append(row)
    # L'ancienne pagination ORDER BY nom,prénom pouvait répéter une ligne et omettre son homonyme.
    # Réintroduire uniquement la référence source attendue : le backend vérifiera son existence réelle.
    audited_refs = {row.get('source_ref') for row in dev_clients}
    for index, row in enumerate(legacy.get('CL', [])):
        ref = f'CL:{index}'
        if index == 0 or ref in audited_refs:
            continue
        dev_clients.append({
            'id': index, 'source_ref': ref, 'last_name': row[2], 'first_name': row[3],
            'phone': row[6] if len(row) > 6 else '', 'mobile': '', 'postal_code': str(row[8]) if len(row) > 8 else '',
            'auditOmissionRecoveredFromLegacy': True,
        })
    dev_by_uid = collections.defaultdict(list)
    for row in dev_clients:
        if str(row.get('source_ref') or '').startswith('CL:') and str(row.get('postal_code') or '').isdigit():
            dev_by_uid[int(row['postal_code'])].append(row)

    custom_by_identity = collections.defaultdict(list)
    for row in dev_clients:
        if not row.get('source_ref'):
            custom_by_identity[(norm(row['last_name']), norm(row['first_name']), phone(row.get('phone') or row.get('mobile')))].append(row)

    clients = []
    client_match = {}
    unmatched_custom = []
    reconciliation_phones = {}
    shared_invoice_matches = []
    for item in source['clients']:
        uid = int(item['officialUid'])
        candidates = dev_by_uid.get(uid, [])
        if len(candidates) > 1:
            raise RuntimeError(f'Plusieurs lignes CL pour UID client {uid}')
        legacy_ref = None
        match_id = None
        if candidates:
            row = candidates[0]
            if norm(row['last_name']) != norm(item['lastName']) or norm(row['first_name']) != norm(item['firstName']):
                raise RuntimeError(f'Identité différente pour UID {uid}: {row["last_name"]} {row["first_name"]} / {item["lastName"]} {item["firstName"]}')
            legacy_ref = row['source_ref']
            match_id = None
            client_match[uid] = {'mode': 'legacySourceRef', 'id': row['id'], 'sourceRef': legacy_ref}
        else:
            official_phones = {phone(item.get('phone')), phone(item.get('mobile'))} - {''}
            custom = []
            for row in dev_clients:
                if row.get('source_ref'):
                    continue
                if norm(row['last_name']) != norm(item['lastName']) or norm(row['first_name']) != norm(item['firstName']):
                    continue
                current_phones = {phone(row.get('phone')), phone(row.get('mobile'))} - {''}
                if official_phones == current_phones or (official_phones and official_phones == current_phones) or (not official_phones and not current_phones):
                    custom.append(row)
            if len(custom) == 1:
                match_id = custom[0]['id']
                client_match[uid] = {'mode': 'matchExistingId', 'id': match_id, 'sourceRef': None}
            elif len(custom) > 1:
                raise RuntimeError(f'Homonymes locaux ambigus pour UID {uid}')
            else:
                invoice_uids_for_match = [int(invoice['officialUid']) for invoice in order_map.get(uid, [])]
                shared = []
                for row in dev_clients:
                    if row.get('source_ref') or norm(row['last_name']) != norm(item['lastName']) or norm(row['first_name']) != norm(item['firstName']):
                        continue
                    shared_invoices = [invoice_uid for invoice_uid in invoice_uids_for_match if int((dev_invoice_by_uid.get(invoice_uid) or {}).get('client_id') or 0) == int(row['id'])]
                    if shared_invoices:
                        shared.append((row, shared_invoices))
                if len(shared) == 1:
                    row, shared_invoices = shared[0]
                    match_id = row['id']
                    reconciliation_phones[uid] = row.get('phone') or ''
                    client_match[uid] = {'mode': 'matchExistingIdSharedInvoice', 'id': match_id, 'sourceRef': None}
                    shared_invoice_matches.append({'officialUid': uid, 'clientId': match_id, 'invoiceOfficialUids': shared_invoices})
                elif len(shared) > 1:
                    raise RuntimeError(f'Plusieurs fiches locales partagent les factures officielles UID {uid}')
                else:
                    unmatched_custom.append(uid)
                    client_match[uid] = {'mode': 'insert', 'id': None, 'sourceRef': None}
        invoice_uids = [int(invoice['officialUid']) for invoice in order_map.get(uid, [])]
        unknown_invoices = [invoice_uid for invoice_uid in invoice_uids if invoice_uid not in invoice_numbers]
        if unknown_invoices:
            raise RuntimeError(f'Factures non normalisées pour client {uid}: {unknown_invoices}')
        clients.append({
            'officialUid': uid, 'legacySourceRef': legacy_ref, 'matchExistingId': match_id,
            'kind': item.get('kind') or '', 'civility': item.get('civility') or '',
            'lastName': item['lastName'], 'firstName': item['firstName'], 'email': item.get('email') or '',
            'phone': item.get('phone') or '', 'mobile': item.get('mobile') or '',
            'mobileCountryCode': item.get('mobileCountryCode') or '', 'mobileTerritory': item.get('mobileTerritory') or {},
            'otherPhone': item.get('otherPhone') or '', 'origin': item.get('origin') or {},
            'address': item.get('address') or '', 'postalCode': item.get('postalCode') or '',
            'city': item.get('city') or '', 'country': item.get('country') or '',
            'ageRange': item.get('ageRange') or {}, 'birthday': item.get('birthday') or '',
            'reliability': item.get('reliability') or {}, 'vaccination': item.get('vaccination') or {},
            'satisfaction': int(float(item.get('satisfaction') or 0)), 'accountingCode': item.get('accountingCode') or '',
            'constraint': item.get('constraint') or '', 'loyaltyPoints': float(item.get('loyaltyPoints') or 0),
            'employee': item.get('employee') or {}, 'comments': item.get('comments') or '',
            'smsAccepted': bool(item.get('smsAccepted')), 'newsletterAccepted': bool(item.get('newsletterAccepted')),
            'totalRevenueCollected': item.get('totalRevenueCollected'),
            'exchanges': item.get('exchanges') or [], 'followup': item.get('followup') or {},
            'statistics': item.get('statistics') or {}, 'invoiceOfficialUids': invoice_uids,
        })

    legacy_event_to_ref = {}
    for index, row in enumerate(legacy.get('RDV', []), 1):
        if len(row) > 14 and str(row[14] or '').isdigit():
            event_id = int(row[14])
            ref = f'RDV:{index}'
            if event_id in legacy_event_to_ref and legacy_event_to_ref[event_id] != ref:
                raise RuntimeError(f'UID RDV dupliqué dans ancien export: {event_id}')
            legacy_event_to_ref[event_id] = ref
    dev_refs = {row.get('source_ref') for row in dev['appointments']}
    dev_official_events = set()
    for row in dev['appointments']:
        match = re.match(r'OFFICIAL(?::EVENT)?:RDV:(\d+)$|^OFFICIAL_EVENT:(\d+)$', str(row.get('source_ref') or ''))
        if match:
            dev_official_events.add(int(match.group(1) or match.group(2)))

    appointments = []
    seen_events = set()
    for client in source['clients']:
        uid = int(client['officialUid'])
        for item in client['appointments']:
            event_id = item.get('officialEventId')
            if not event_id:
                raise RuntimeError(f'Rendez-vous sans UID officiel pour client {uid}: {item.get("rawCells")}')
            event_id = int(event_id)
            if event_id in seen_events:
                raise RuntimeError(f'UID rendez-vous officiel dupliqué: {event_id}')
            seen_events.add(event_id)
            if not item.get('date') or not item.get('startTime') or not item.get('endTime'):
                raise RuntimeError(f'Horaire incomplet pour RDV {event_id}')
            invoice_uid = item.get('invoiceOfficialUid')
            if invoice_uid and int(invoice_uid) not in invoice_numbers:
                raise RuntimeError(f'Facture inconnue pour RDV {event_id}: {invoice_uid}')
            if invoice_uid and str(item.get('invoiceNumber')) != invoice_numbers[int(invoice_uid)]:
                raise RuntimeError(f'Numéro facture incohérent pour RDV {event_id}')
            legacy_ref = legacy_event_to_ref.get(event_id)
            appointments.append({
                'officialEventId': event_id, 'legacySourceRef': legacy_ref, 'clientOfficialUid': uid,
                'service': item['service'], 'employee': item['employee'], 'date': item['date'],
                'startTime': item['startTime'], 'endTime': item['endTime'], 'status': item['status'],
                'room': item['room'], 'comment': '' if item['comment'] == '-' else item['comment'],
                'sessionIndex': item['sessionIndex'], 'sessionTotal': item['sessionTotal'],
                'invoiceOfficialUid': int(invoice_uid) if invoice_uid else None, 'invoiceNumber': item.get('invoiceNumber'),
                'officialPayload': {key: item.get(key) for key in ('billingState', 'subscriptionId', 'activityId', 'voucherNumber', 'sessionsLabel', 'dateLabel', 'timeLabel', 'detailUrl', 'invoiceUrl', 'rowClass', 'rawCells')},
            })

    all_order_uids = [int(invoice['officialUid']) for invoices in order_map.values() for invoice in invoices]
    duplicate_invoice_clients = [uid for uid, count in collections.Counter(all_order_uids).items() if count > 1]
    if duplicate_invoice_clients:
        raise RuntimeError(f'Factures rattachées à plusieurs clients: {duplicate_invoice_clients[:20]}')
    order_uid_set = set(all_order_uids)
    raw_missing_order_links = sorted(set(invoice_numbers) - order_uid_set)
    expected_invoice_clients = {
        str(invoice_uid): {'mode': 'activeClientOrderTab', 'clientOfficialUid': client_uid}
        for client_uid, invoices in order_map.items() for invoice_uid in [int(invoice['officialUid']) for invoice in invoices]
    }
    # Deux anciennes fiches ont été remplacées par une fiche active de même identité.
    # Les autres anciennes fiches sont déjà représentées par les fiches archive créées lors de l'import des factures.
    active_aliases = {672: 682, 158: 161}
    resolved_aliases = []
    preserved_archives = []
    for invoice_uid in raw_missing_order_links:
        probe = probe_by_invoice.get(invoice_uid)
        if not probe or len(probe.get('detailClientOfficialIds') or []) != 1:
            raise RuntimeError(f'Client officiel non confirmé dans le détail de la facture {invoice_uid}')
        old_uid = int(probe['detailClientOfficialIds'][0])
        supplement = supplement_by_uid.get(old_uid)
        if not supplement or invoice_uid not in [int(row['officialUid']) for row in supplement['orderTab']['invoices']]:
            raise RuntimeError(f'Lien facture {invoice_uid} absent de l’onglet de l’ancien client {old_uid}')
        if old_uid in active_aliases:
            active_uid = active_aliases[old_uid]
            active = source_by_uid[active_uid]
            if norm(active['lastName']) != norm(supplement['lastName']) or norm(active['firstName']) != norm(supplement['firstName']):
                raise RuntimeError(f'Identité différente entre ancien client {old_uid} et actif {active_uid}')
            old_phones = {phone(supplement.get(key)) for key in ('phone', 'mobile', 'otherPhone')} - {''}
            active_phones = {phone(active.get(key)) for key in ('phone', 'mobile', 'otherPhone')} - {''}
            active_phones |= {phone(active.get('listing', {}).get('phoneListing'))} - {''}
            if not old_phones & active_phones:
                raise RuntimeError(f'Téléphone différent entre ancien client {old_uid} et actif {active_uid}')
            expected_invoice_clients[str(invoice_uid)] = {'mode': 'verifiedActiveAlias', 'clientOfficialUid': active_uid, 'legacyClientOfficialUid': old_uid}
            resolved_aliases.append({'invoiceOfficialUid': invoice_uid, 'fromClientOfficialUid': old_uid, 'toClientOfficialUid': active_uid})
        else:
            dev_invoice = dev_invoice_by_uid.get(invoice_uid)
            client_id = int(dev_invoice.get('client_id') or 0) if dev_invoice else 0
            archive = dev_client_by_id.get(client_id)
            if not archive or archive.get('source_ref'):
                raise RuntimeError(f'Fiche archive locale non confirmée pour facture {invoice_uid} et ancien client {old_uid}')
            expected_invoice_clients[str(invoice_uid)] = {'mode': 'preservedOfficialArchive', 'clientId': client_id, 'legacyClientOfficialUid': old_uid}
            preserved_archives.append({'invoiceOfficialUid': invoice_uid, 'clientOfficialUid': old_uid, 'clientId': client_id})
    missing_order_links = sorted(set(invoice_numbers) - {int(uid) for uid in expected_invoice_clients})
    if missing_order_links:
        raise RuntimeError(f'Liens factures clients non résolus: {missing_order_links}')
    (OUT / 'expected-invoice-client-links.json').write_text(json.dumps(expected_invoice_clients, ensure_ascii=False, indent=2), encoding='utf-8')
    existing_legacy_matches = sum(1 for item in appointments if item['legacySourceRef'] in dev_refs)
    existing_official_matches = sum(1 for item in appointments if item['officialEventId'] in dev_official_events)
    comparison = {
        'officialClients': len(clients), 'devActiveClientsBefore': len(dev_clients),
        'clientMatches': dict(collections.Counter(match['mode'] for match in client_match.values())),
        'sharedInvoiceMatches': shared_invoice_matches,
        'newOfficialClientUids': unmatched_custom,
        'officialAppointments': len(appointments), 'devAppointmentsBefore': len(dev['appointments']),
        'appointmentsMatchedByLegacyRef': existing_legacy_matches,
        'appointmentsMatchedByOfficialId': existing_official_matches,
        'appointmentsToInsert': len(appointments) - len({item['officialEventId'] for item in appointments if item['legacySourceRef'] in dev_refs or item['officialEventId'] in dev_official_events}),
        'appointmentInvoiceLinks': sum(bool(item['invoiceOfficialUid']) for item in appointments),
        'activeClientInvoiceLinks': len(all_order_uids), 'uniqueActiveClientInvoiceLinks': len(order_uid_set),
        'clientInvoiceLinks': len(expected_invoice_clients), 'uniqueClientInvoiceLinks': len(expected_invoice_clients),
        'invoiceUidsOutsideActiveOrderTabs': raw_missing_order_links,
        'verifiedActiveAliasLinks': resolved_aliases, 'preservedOfficialArchiveLinks': preserved_archives,
        'normalizedInvoices': len(invoice_numbers), 'invoiceUidsMissingClientOrderLink': missing_order_links,
        'exchanges': sum(len(item['exchanges']) for item in clients),
        'clientsWithFollowup': sum(any(isinstance(value, dict) and value.get('id') not in (None, '', '0') for value in item['followup'].values()) or bool(item['followup'].get('id')) for item in clients),
        'cashSummaryBefore': dev['summary']['cashSummary'],
        'abessControl': next(item for item in clients if item['officialUid'] == 794),
        'abessAppointmentCount': sum(item['clientOfficialUid'] == 794 for item in appointments),
    }
    reconciliation_items = []
    for item in clients:
        uid = int(item['officialUid'])
        if uid in reconciliation_phones:
            reconciliation = dict(item)
            reconciliation['phone'] = reconciliation_phones[uid]
            reconciliation_items.append(reconciliation)
    (OUT / 'sync-client-reconciliation.json').write_text(json.dumps({'count': len(reconciliation_items), 'clients': reconciliation_items}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'sync-clients.json').write_text(json.dumps({'count': len(clients), 'clients': clients}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'sync-appointments.json').write_text(json.dumps({'count': len(appointments), 'appointments': appointments}, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'client-match-map.json').write_text(json.dumps(client_match, ensure_ascii=False, indent=2), encoding='utf-8')
    (OUT / 'preimport-comparison.json').write_text(json.dumps(comparison, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(comparison, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
