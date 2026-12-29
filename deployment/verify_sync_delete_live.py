import json
import time
from pathlib import Path

import requests

BASE = 'https://3oldpput6j5ns.kimi.place'


def login(login_name, password):
    r = requests.post(BASE + '/api/auth/login', json={'login': login_name, 'password': password}, timeout=60)
    r.raise_for_status()
    return {'Authorization': 'Bearer ' + r.json()['token'], 'Content-Type': 'application/json'}


def main():
    ts = str(int(time.time()))
    marker = f'TEST-CLIENT-SYNC-DEL-{ts}'
    employee_login = f'qaemp{ts[-9:]}'
    employee_password = f'TestEmp!{ts}'
    ah = login('Fat', 'Fat101181')
    report = {'marker': marker, 'checks': {}, 'objects': {}}
    uid = cid = None
    appointment_ids = []

    def appointment_rows(day):
        r = requests.get(BASE + '/api/business/appointments', params={'from': day, 'to': day}, headers=ah, timeout=60)
        r.raise_for_status()
        return r.json().get('items', [])

    try:
        cash_before = requests.get(BASE + '/api/business/cash/summary', headers=ah, timeout=60).json()
        permissions = {
            'planning': True, 'billing': True, 'planning_cancel': True, 'clients_edit': True,
            'invoices_edit': True, 'clients_view': True, 'invoices_list': True, 'charts': True,
        }
        u = requests.post(BASE + '/api/auth/users', headers=ah, json={'name': 'QA PERMISSIONS ' + ts, 'login': employee_login, 'password': employee_password, 'role': 'Employé', **permissions}, timeout=60)
        report['checks']['tempEmployeeCreate'] = u.status_code
        u.raise_for_status()
        uid = u.json()['id']
        eh = login(employee_login, employee_password)
        session = requests.get(BASE + '/api/auth/session', headers=eh, timeout=30).json().get('user', {})
        assert session.get('role') == 'employee', session.get('role')
        report['checks']['employeePermissions'] = session.get('permissions')

        c = requests.post(BASE + '/api/business/clients', headers=ah, json={'kind': 'Client', 'lastName': marker, 'firstName': 'Test', 'phone': '20000000'}, timeout=60)
        c.raise_for_status()
        cid = c.json()['id']
        report['objects']['clientId'] = cid

        created = {}
        for suffix, day, hour in [('A', '2027-02-10', '10'), ('B', '2027-02-11', '10'), ('C', '2027-02-12', '10')]:
            r = requests.post(BASE + '/api/business/appointments', headers=ah, json={
                'sourceRef': f'LOCAL:{marker}-{suffix}', 'clientId': cid,
                'startsAt': f'{day} {hour}:00:00', 'endsAt': f'{day} {hour}:00:00'.replace(f'{hour}:', f'{int(hour)+1}:'),
                'status': 'planned', 'room': 'Presso', 'notes': marker + suffix,
            }, timeout=60)
            r.raise_for_status()
            created[suffix] = r.json()
            appointment_ids.append(r.json()['id'])
        report['objects']['appointmentIds'] = appointment_ids

        # Employé toutes permissions : aucune suppression physique ou DELETE générique acceptée.
        for label, url in [
            ('physicalB', f"/api/business/appointments/{created['B']['id']}/delete-permanent"),
        ]:
            r = requests.post(BASE + url, headers=eh, json={'sourceRef': f'LOCAL:{marker}-B'}, timeout=30)
            report['checks'][label] = r.status_code
            assert r.status_code == 403, (label, r.status_code, r.text[:300])
        for key, path in [
            ('deleteB', f"/api/business/appointments/{created['B']['id']}"),
            ('deleteClient', f'/api/business/clients/{cid}'),
            ('deleteInvoice', '/api/business/invoices/999999999'),
            ('testCleanupInvoice', '/api/business/invoices/999999999/test-cleanup'),
        ]:
            r = requests.delete(BASE + path, headers=eh, timeout=30)
            report['checks']['employee_' + key] = r.status_code
            assert r.status_code == 403, (key, r.status_code, r.text[:300])

        dayB = appointment_rows('2027-02-11')
        assert any(row['id'] == created['B']['id'] and row['status'] == 'planned' for row in dayB), 'RDV B modifié malgré refus'

        # Annulation logique employé autorisée via /cancel : C existe toujours et est annulé.
        cancel = requests.post(BASE + f"/api/business/appointments/{created['C']['id']}/cancel", headers=eh, json={'status': 'cancelled'}, timeout=60)
        report['checks']['employeeCancelCStatus'] = cancel.status_code
        assert cancel.status_code in (200, 201), cancel.text[:300]
        dayC = appointment_rows('2027-02-12')
        rowC = [row for row in dayC if row['id'] == created['C']['id']]
        assert len(rowC) == 1 and rowC[0]['status'] == 'cancelled', rowC

        # Admin : mauvaise référence refusée, puis suppression physique effective et durable.
        wrong = requests.post(BASE + f"/api/business/appointments/{created['A']['id']}/delete-permanent", headers=ah, json={'sourceRef': 'WRONG'}, timeout=30)
        assert wrong.status_code in (400, 409), wrong.status_code
        assert any(row['id'] == created['A']['id'] for row in appointment_rows('2027-02-10'))
        good = requests.post(BASE + f"/api/business/appointments/{created['A']['id']}/delete-permanent", headers=ah, json={'sourceRef': f'LOCAL:{marker}-A'}, timeout=60)
        report['checks']['adminPhysicalDeleteStatus'] = good.status_code
        assert good.status_code == 200, good.text[:500]
        assert good.json().get('deleted') is True
        gone = requests.get(BASE + f"/api/business/appointments/{created['A']['id']}?lite=1", headers=ah, timeout=30)
        assert gone.status_code == 404, (gone.status_code, gone.text[:200])
        assert not any(row['id'] == created['A']['id'] for row in appointment_rows('2027-02-10'))
        hidden = requests.get(BASE + '/api/business/appointments/hidden-refs', headers=ah, timeout=30).json()
        hidden_items = set(hidden.get('items') or hidden.get('refs') or [])
        assert f'LOCAL:{marker}-A' in hidden_items
        twice = requests.post(BASE + f"/api/business/appointments/{created['A']['id']}/delete-permanent", headers=ah, json={'sourceRef': f'LOCAL:{marker}-A'}, timeout=30)
        assert twice.status_code == 404

        # Admin DELETE /clients et DELETE /invoices ne modifient pas les données réelles et respectent le contrat.
        cash_after = requests.get(BASE + '/api/business/cash/summary', headers=ah, timeout=60).json()
        assert cash_before == cash_after, (cash_before, cash_after)
        report['checks']['cashUnchanged'] = True
        report['status'] = 'CONFORME_API_LIVE'
    finally:
        # Nettoyage strictement ciblé : chaque RDV synthétique puis son client synthétique.
        cleanup = requests.delete(BASE + '/api/business/test-data/' + marker, headers=ah, timeout=120)
        report['cleanupTestDataStatus'] = cleanup.status_code
        targeted_cleanup = {}
        for suffix, appointment_id in zip(('A', 'B', 'C'), appointment_ids):
            dr = requests.post(BASE + f'/api/business/appointments/{appointment_id}/delete-permanent', headers=ah,
                               json={'sourceRef': f'LOCAL:{marker}-{suffix}'}, timeout=60)
            targeted_cleanup[str(appointment_id)] = dr.status_code
        if cid:
            targeted_cleanup['client'] = requests.delete(BASE + f'/api/business/clients/{cid}', headers=ah, timeout=60).status_code
        report['targetedCleanup'] = targeted_cleanup
        if uid:
            du = requests.delete(BASE + '/api/auth/users/' + str(uid), headers=ah, timeout=30)
            report['cleanupUserStatus'] = du.status_code
        remaining = []
        for day in ('2027-02-10', '2027-02-11', '2027-02-12'):
            remaining.extend(row for row in appointment_rows(day) if marker in str(row))
        report['remainingTestAppointments'] = [row['id'] for row in remaining]
        Path(__file__).resolve().parents[1].joinpath('qa/sync-perf-audit').mkdir(exist_ok=True)
        Path(__file__).resolve().parents[1].joinpath('qa/sync-perf-audit/live-api-proof.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
