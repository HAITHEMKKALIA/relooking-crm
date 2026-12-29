import json
import time
from pathlib import Path

import requests

BASE = 'https://3oldpput6j5ns.kimi.place'


def main():
    marker = f'TEST-CLIENT-SYNC-DEL-MOVE-{int(time.time())}'
    login = requests.post(BASE + '/api/auth/login', json={'login': 'Fat', 'password': 'Fat101181'}, timeout=60)
    login.raise_for_status()
    headers = {'Authorization': 'Bearer ' + login.json()['token'], 'Content-Type': 'application/json'}
    report = {'marker': marker, 'steps': {}}
    client_id = appointment_id = None
    source_ref = f'LOCAL:{marker}'

    def call(method, path, **kwargs):
        response = requests.request(method, BASE + path, headers=headers, timeout=60, **kwargs)
        if response.status_code >= 400:
            raise AssertionError(f'{method} {path}: {response.status_code} {response.text[:400]}')
        return response.json() if response.content else {}

    def detail():
        return call('GET', f'/api/business/appointments/{appointment_id}?lite=1')

    try:
        client = call('POST', '/api/business/clients', json={
            'kind': 'Client', 'lastName': marker, 'firstName': 'Déplacement', 'phone': '20000002'
        })
        client_id = client['id']
        appointment = call('POST', '/api/business/appointments', json={
            'sourceRef': source_ref, 'clientId': client_id,
            'startsAt': '2027-04-10 10:00:00', 'endsAt': '2027-04-10 11:00:00',
            'status': 'planned', 'room': 'Presso', 'notes': marker,
        })
        appointment_id = appointment['id']
        report['appointmentId'] = appointment_id

        call('POST', f'/api/business/appointments/{appointment_id}/cancel', json={'status': 'cancelled'})
        cancelled = detail()
        assert cancelled['status'] == 'cancelled' and cancelled['room'] == 'Presso'
        report['steps']['cancelled'] = {'id': appointment_id, 'status': cancelled['status'], 'room': cancelled['room']}

        call('PUT', f'/api/business/appointments/{appointment_id}', json={
            'clientId': client_id, 'startsAt': '2027-04-10 10:00:00', 'endsAt': '2027-04-10 11:00:00',
            'status': cancelled['status'], 'room': '4 en 1', 'notes': cancelled.get('notes') or marker,
        })
        moved_room = detail()
        assert moved_room['id'] == appointment_id and moved_room['status'] == 'cancelled' and moved_room['room'] == '4 en 1'
        report['steps']['roomMoved'] = {'id': moved_room['id'], 'status': moved_room['status'], 'room': moved_room['room']}

        call('PUT', f'/api/business/appointments/{appointment_id}', json={
            'clientId': client_id, 'startsAt': '2027-04-12 14:00:00', 'endsAt': '2027-04-12 15:00:00',
            'status': moved_room['status'], 'room': moved_room['room'], 'notes': moved_room.get('notes') or marker,
        })
        # Nouvelle lecture HTTP indépendante : aucun état navigateur/réponse précédente réutilisé.
        final = detail()
        assert final['id'] == appointment_id and final['status'] == 'cancelled'
        assert final['room'] == '4 en 1' and str(final['starts_at']).startswith('2027-04-12')
        matches = call('GET', '/api/business/appointments', params={'sourceRef': source_ref, 'lite': 1}).get('items', [])
        old_day = call('GET', '/api/business/appointments', params={'from': '2027-04-10', 'to': '2027-04-10', 'lite': 1}).get('items', [])
        new_day = call('GET', '/api/business/appointments', params={'from': '2027-04-12', 'to': '2027-04-12', 'lite': 1}).get('items', [])
        assert len(matches) == 1 and matches[0]['id'] == appointment_id
        assert not any(row['id'] == appointment_id for row in old_day)
        assert sum(row['id'] == appointment_id for row in new_day) == 1
        report['steps']['dateMovedAndReopened'] = {
            'id': final['id'], 'status': final['status'], 'room': final['room'],
            'startsAt': final['starts_at'], 'sameReferenceRows': len(matches),
            'oldDateRows': 0, 'newDateRows': 1,
        }
        report['status'] = 'CONFORME_DEPLACEMENT_UNIQUE_PERSISTANT'
    finally:
        if appointment_id:
            response = requests.post(BASE + f'/api/business/appointments/{appointment_id}/delete-permanent',
                                     headers=headers, json={'sourceRef': source_ref}, timeout=60)
            report['cleanupAppointmentStatus'] = response.status_code
        if client_id:
            response = requests.delete(BASE + f'/api/business/clients/{client_id}', headers=headers, timeout=60)
            report['cleanupClientStatus'] = response.status_code
        path = Path(__file__).resolve().parents[1] / 'qa/sync-perf-audit/move-api-proof.json'
        path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
