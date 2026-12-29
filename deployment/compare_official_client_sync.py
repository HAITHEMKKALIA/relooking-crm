import collections
import datetime as dt
import json
import re
from pathlib import Path

OUT = Path(__file__).resolve().parent / 'official-clients'


def parse_json(value):
    result = value
    for _ in range(2):
        if not isinstance(result, str):
            break
        try:
            result = json.loads(result)
        except Exception:
            return {}
    return result if isinstance(result, (dict, list)) else {}


def label(value):
    if isinstance(value, dict):
        return str(value.get('label') or value.get('name') or value.get('value') or '')
    if isinstance(value, str) and value.strip().startswith('{'):
        return label(parse_json(value))
    return str(value or '')


def number(value):
    return round(float(value or 0), 6)


def service_label(value):
    # Le contrat rattache les prestations existantes par libellé normalisé trim/casse,
    # sans réécrire leur libellé partagé ni créer de doublon.
    return re.sub(r'\s+', ' ', str(value or '').strip()).casefold()


def boolean(value):
    return value is True or value in (1, '1')


def iso_date(value):
    text = str(value or '')
    match = re.match(r'(\d{4})-(\d{2})-(\d{2})', text)
    if match:
        return match.group(0)
    match = re.match(r'(\d{2})/(\d{2})/(\d{4})', text)
    return f'{match[3]}-{match[2]}-{match[1]}' if match else ''


def minute(value):
    match = re.match(r'(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})', str(value or ''))
    return f'{match[1]} {match[2]}:{match[3]}' if match else ''


def differences(expected, actual, path='', output=None):
    output = output if output is not None else []
    if type(expected) != type(actual) and not (isinstance(expected, (int, float)) and isinstance(actual, (int, float))):
        output.append({'path': path, 'expected': expected, 'actual': actual})
    elif isinstance(expected, dict):
        for key in expected:
            differences(expected[key], actual.get(key) if isinstance(actual, dict) else None, f'{path}.{key}' if path else key, output)
    elif isinstance(expected, list):
        if not isinstance(actual, list) or len(expected) != len(actual):
            output.append({'path': path + '.length', 'expected': len(expected), 'actual': len(actual) if isinstance(actual, list) else actual})
        if isinstance(actual, list):
            for index, (left, right) in enumerate(zip(expected, actual)):
                differences(left, right, f'{path}[{index}]', output)
    elif isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
        if abs(expected - actual) > 0.000001:
            output.append({'path': path, 'expected': expected, 'actual': actual})
    elif expected != actual:
        output.append({'path': path, 'expected': expected, 'actual': actual})
    return output


def expected_client(item):
    return {
        'officialUid': int(item['officialUid']), 'kind': item.get('kind') or '', 'civility': item.get('civility') or '',
        'lastName': item['lastName'], 'firstName': item['firstName'], 'email': item.get('email') or '',
        'phone': item.get('phone') or '', 'mobile': item.get('mobile') or '',
        'mobileCountryCode': item.get('mobileCountryCode') or '', 'mobileTerritory': label(item.get('mobileTerritory')),
        'otherPhone': item.get('otherPhone') or '', 'origin': label(item.get('origin')),
        'address': item.get('address') or '', 'postalCode': item.get('postalCode') or '',
        'city': item.get('city') or '', 'country': item.get('country') or '',
        'ageRange': label(item.get('ageRange')), 'birthday': iso_date(item.get('birthday')),
        'reliability': label(item.get('reliability')), 'vaccination': label(item.get('vaccination')),
        'satisfaction': int(item.get('satisfaction') or 0), 'accountingCode': item.get('accountingCode') or '',
        'constraint': item.get('constraint') or '', 'loyaltyPoints': number(item.get('loyaltyPoints')),
        'employee': label(item.get('employee')), 'comments': item.get('comments') or '',
        'smsAccepted': bool(item.get('smsAccepted')), 'newsletterAccepted': bool(item.get('newsletterAccepted')),
        'totalRevenueCollected': number(item.get('totalRevenueCollected')),
        'exchanges': item.get('exchanges') or [], 'followup': item.get('followup') or {},
        'statistics': item.get('statistics') or {},
    }


def actual_client(item):
    payload = parse_json(item.get('official_payload') if item.get('official_payload') is not None else item.get('official_payload_json'))
    return {
        'officialUid': int(item.get('official_uid') or 0), 'kind': item.get('kind') or '', 'civility': item.get('civility') or '',
        'lastName': item.get('last_name') or '', 'firstName': item.get('first_name') or '', 'email': item.get('email') or '',
        'phone': item.get('phone') or '', 'mobile': item.get('mobile') or '',
        'mobileCountryCode': str(item.get('mobile_country_code') or ''), 'mobileTerritory': label(item.get('mobile_territory') or payload.get('mobileTerritory')),
        'otherPhone': item.get('other_phone') or '', 'origin': label(item.get('origin') or payload.get('origin')),
        'address': item.get('address') or '', 'postalCode': item.get('postal_code') or '',
        'city': item.get('city') or '', 'country': item.get('country') or '',
        'ageRange': label(item.get('age_range') or payload.get('ageRange')), 'birthday': iso_date(item.get('birth_date')),
        'reliability': label(item.get('reliability') or payload.get('reliability')), 'vaccination': label(item.get('vaccination') or payload.get('vaccination')),
        'satisfaction': int(item.get('satisfaction') or 0), 'accountingCode': item.get('accounting_code') or '',
        'constraint': item.get('constraint_text') or '', 'loyaltyPoints': number(item.get('loyalty_points')),
        'employee': label(item.get('employee_name') or payload.get('employee')), 'comments': item.get('notes') or '',
        'smsAccepted': boolean(item.get('sms_accepted')), 'newsletterAccepted': boolean(item.get('newsletter_accepted')),
        'totalRevenueCollected': number(item.get('total_revenue_collected')),
        'exchanges': payload.get('exchanges') or [], 'followup': payload.get('followup') or {},
        'statistics': payload.get('statistics') or {},
    }


def expected_appointment(item):
    return {
        'officialEventId': int(item['officialEventId']), 'clientOfficialUid': int(item['clientOfficialUid']),
        'service': service_label(item['service']), 'employee': item['employee'], 'startsAt': f"{item['date']} {item['startTime']}",
        'endsAt': f"{item['date']} {item['endTime']}", 'status': item['status'], 'room': item['room'],
        'sessionIndex': item.get('sessionIndex'), 'sessionTotal': item.get('sessionTotal'),
        'invoiceOfficialUid': item.get('invoiceOfficialUid'), 'invoiceNumber': item.get('invoiceNumber'),
        'comment': str(item.get('comment') or '').strip(), 'officialPayload': item.get('officialPayload') or {},
    }


def appointment_comment(item):
    payload = parse_json(item.get('official_payload') if item.get('official_payload') is not None else item.get('official_payload_json'))
    direct = item.get('comment') if item.get('comment') is not None else payload.get('comment')
    if direct is not None:
        return str(direct).strip()
    notes = str(item.get('notes') or '')
    if not notes.startswith('[CRM_META]'):
        return notes.strip()
    lines = notes.split('\n')[1:]
    if lines and re.match(r'^Séance (?:nc|\d+)/\d*$', lines[-1], re.I):
        lines.pop()
    return '\n'.join(lines).strip()


def actual_appointment(item, client_uid_by_id, invoice_uid_by_id):
    return {
        'officialEventId': int(item.get('official_event_id') or 0),
        'clientOfficialUid': int(client_uid_by_id.get(int(item.get('client_id') or 0)) or 0),
        'service': service_label(item.get('service_name')), 'employee': item.get('employee_name') or '',
        'startsAt': minute(item.get('starts_at')), 'endsAt': minute(item.get('ends_at')),
        'status': item.get('status') or '', 'room': item.get('room') or '',
        'sessionIndex': item.get('session_index'), 'sessionTotal': item.get('session_total'),
        'invoiceOfficialUid': int(item.get('official_invoice_uid') or invoice_uid_by_id.get(int(item.get('invoice_id') or 0)) or 0) or None,
        'invoiceNumber': item.get('invoice_number'), 'comment': appointment_comment(item),
        'officialPayload': parse_json(item.get('official_payload') if item.get('official_payload') is not None else item.get('official_payload_json')),
    }


def main():
    before = json.loads((OUT / 'dev-before.json').read_text(encoding='utf-8'))
    after = json.loads((OUT / 'dev-after.json').read_text(encoding='utf-8'))
    clients = json.loads((OUT / 'sync-clients.json').read_text(encoding='utf-8'))['clients']
    appointments = json.loads((OUT / 'sync-appointments.json').read_text(encoding='utf-8'))['appointments']
    expected_invoice_links = json.loads((OUT / 'expected-invoice-client-links.json').read_text(encoding='utf-8'))
    preimport = json.loads((OUT / 'preimport-comparison.json').read_text(encoding='utf-8'))
    actual_clients = after['clients']
    actual_appointments = after['appointments']
    actual_invoices = after['invoices']
    client_by_uid = collections.defaultdict(list)
    for item in actual_clients:
        if item.get('official_uid') is not None:
            client_by_uid[int(item['official_uid'])].append(item)
    appointment_by_id = collections.defaultdict(list)
    for item in actual_appointments:
        if item.get('official_event_id') is not None:
            appointment_by_id[int(item['official_event_id'])].append(item)
    invoice_by_uid = {int(str(item['source_ref'])[4:]): item for item in actual_invoices if str(item.get('source_ref') or '').startswith('OFF:')}
    client_uid_by_id = {int(item['id']): int(item['official_uid']) for item in actual_clients if item.get('official_uid') is not None}
    invoice_uid_by_id = {int(item['id']): uid for uid, item in invoice_by_uid.items()}
    expected_client_uids = {int(item['officialUid']) for item in clients}
    expected_appointment_uids = {int(item['officialEventId']) for item in appointments}
    expected_legacy_refs = {item['legacySourceRef'] for item in clients if item.get('legacySourceRef')}
    actual_legacy_refs = [str(item.get('source_ref') or '') for item in actual_clients]
    actual_legacy_ref_set = set(actual_legacy_refs)

    report = {
        'expectedClients': len(clients), 'actualOfficialClientRows': sum(len(rows) for rows in client_by_uid.values()),
        'expectedAppointments': len(appointments), 'actualOfficialAppointmentRows': sum(len(rows) for rows in appointment_by_id.values()),
        'expectedInvoices': len(expected_invoice_links), 'actualInvoices': len(invoice_by_uid),
        'expectedTotalClients': before['summary']['clientCount'], 'actualTotalClients': after['summary']['clientCount'],
        'expectedTotalAppointments': before['summary']['appointmentCount'] + int(preimport['appointmentsToInsert']),
        'actualTotalAppointments': after['summary']['appointmentCount'],
        'missingClients': [], 'duplicateClientUids': [], 'differentClients': 0,
        'unexpectedClientUids': sorted(set(client_by_uid) - expected_client_uids),
        'missingLegacySourceRefs': sorted(expected_legacy_refs - actual_legacy_ref_set),
        'duplicateLegacySourceRefs': sorted(ref for ref in expected_legacy_refs if actual_legacy_refs.count(ref) > 1),
        'missingAppointments': [], 'duplicateAppointmentUids': [], 'differentAppointments': 0,
        'unexpectedAppointmentUids': sorted(set(appointment_by_id) - expected_appointment_uids),
        'differentInvoiceClientLinks': [], 'samples': {'clients': [], 'appointments': []},
    }
    fields = collections.Counter()
    for expected in clients:
        uid = int(expected['officialUid'])
        rows = client_by_uid.get(uid, [])
        if not rows:
            report['missingClients'].append(uid)
            continue
        if len(rows) > 1:
            report['duplicateClientUids'].append(uid)
        found = differences(expected_client(expected), actual_client(rows[0]))
        if found:
            report['differentClients'] += 1
            for difference in found:
                fields['client.' + difference['path'].split('[')[0]] += 1
            if len(report['samples']['clients']) < 50:
                report['samples']['clients'].append({'officialUid': uid, 'differences': found[:40]})
    for expected in appointments:
        event_id = int(expected['officialEventId'])
        rows = appointment_by_id.get(event_id, [])
        if not rows:
            report['missingAppointments'].append(event_id)
            continue
        if len(rows) > 1:
            report['duplicateAppointmentUids'].append(event_id)
        found = differences(expected_appointment(expected), actual_appointment(rows[0], client_uid_by_id, invoice_uid_by_id))
        if found:
            report['differentAppointments'] += 1
            for difference in found:
                fields['appointment.' + difference['path'].split('[')[0]] += 1
            if len(report['samples']['appointments']) < 50:
                report['samples']['appointments'].append({'officialEventId': event_id, 'differences': found[:40]})
    for invoice_uid_text, expected_link in expected_invoice_links.items():
        invoice_uid = int(invoice_uid_text)
        invoice = invoice_by_uid.get(invoice_uid)
        if not invoice:
            report['differentInvoiceClientLinks'].append({'invoiceOfficialUid': invoice_uid, 'error': 'missing_invoice'})
            continue
        actual_client_id = int(invoice.get('client_id') or 0)
        if expected_link['mode'] == 'preservedOfficialArchive':
            matches = actual_client_id == int(expected_link['clientId'])
        else:
            matches = int(client_uid_by_id.get(actual_client_id) or 0) == int(expected_link['clientOfficialUid'])
        if not matches:
            report['differentInvoiceClientLinks'].append({'invoiceOfficialUid': invoice_uid, 'expected': expected_link, 'actualClientId': actual_client_id})
    report['fieldDifferenceCounts'] = dict(fields)
    report['cashUnchanged'] = before['summary']['cashSummary'] == after['summary']['cashSummary']
    report['cashBefore'] = before['summary']['cashSummary']
    report['cashAfter'] = after['summary']['cashSummary']
    report['appointmentInvoiceLinks'] = sum(item.get('invoiceOfficialUid') is not None for item in appointments)
    report['ncSessionCounters'] = sum(item.get('sessionIndex') is None and item.get('sessionTotal') is not None for item in appointments)
    report['testMarkersRemaining'] = [item['id'] for item in actual_clients if 'TEST-CLIENT-SYNC-' in str(item.get('notes') or '')]
    report['testAppointmentMarkersRemaining'] = [item['id'] for item in actual_appointments if 'TEST-CLIENT-SYNC-' in str(item.get('notes') or '') or str(item.get('source_ref') or '').startswith('TEST-CLIENT-SYNC-')]
    report['abess'] = after['summary'].get('abessHistoryCounts')
    clients_by_id = {int(item['id']): item for item in actual_clients}
    report['abessControlPassed'] = int(clients_by_id.get(8, {}).get('official_uid') or 0) == 794 and any(
        int(row.get('id') or 0) == 8 and int(row.get('appointments') or 0) == 75 and int(row.get('invoices') or 0) == 3
        for row in (report['abess'] or [])
    )
    report['homonymControlPassed'] = (
        int(clients_by_id.get(892, {}).get('official_uid') or 0) == 275
        and int(clients_by_id.get(893, {}).get('official_uid') or 0) == 486
    )
    brik_appointment = (appointment_by_id.get(13950) or [{}])[0]
    report['reconciliationControlsPassed'] = (
        int(clients_by_id.get(60001, {}).get('official_uid') or 0) == 1165
        and int(clients_by_id.get(60002, {}).get('official_uid') or 0) == 1166
        and int((invoice_by_uid.get(949) or {}).get('client_id') or 0) == 60002
        and int(brik_appointment.get('client_id') or 0) == 60002
        and int(brik_appointment.get('official_invoice_uid') or 0) == 949
    )
    report['generatedAt'] = dt.datetime.now(dt.timezone.utc).isoformat()
    (OUT / 'post-import-diff.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    summary = {key: value for key, value in report.items() if key not in ('samples', 'fieldDifferenceCounts', 'cashBefore', 'cashAfter')}
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    failed = any(report[key] for key in (
        'missingClients', 'duplicateClientUids', 'differentClients', 'unexpectedClientUids',
        'missingLegacySourceRefs', 'duplicateLegacySourceRefs', 'missingAppointments',
        'duplicateAppointmentUids', 'differentAppointments', 'unexpectedAppointmentUids',
        'differentInvoiceClientLinks', 'testMarkersRemaining', 'testAppointmentMarkersRemaining'
    )) or not report['cashUnchanged']
    failed = failed or report['actualOfficialClientRows'] != report['expectedClients']
    failed = failed or report['actualOfficialAppointmentRows'] != report['expectedAppointments']
    failed = failed or report['actualTotalClients'] != report['expectedTotalClients']
    failed = failed or report['actualTotalAppointments'] != report['expectedTotalAppointments']
    failed = failed or not all(report[key] for key in ('abessControlPassed', 'homonymControlPassed', 'reconciliationControlsPassed'))
    if failed:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
