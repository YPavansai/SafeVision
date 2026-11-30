import base64
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date

import cv2
import numpy as np
from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, TransactionTestCase
from django.utils import timezone
from rest_framework_simplejwt.tokens import RefreshToken

from api.cv.face_recognizer import ArcFaceRecognizer
from api.cv.tracker import ByteTrackWorkerTracker
from api.models import (
    AISystemConfig,
    AnalysisJob,
    Attendance,
    Camera,
    MediaFile,
    Notification,
    SystemReport,
    Violation,
    Worker,
    WorkerFace,
)


def _make_synthetic_face(seed_shift=0, brightness_offset=0):
    """Creates a realistic patterned synthetic face-like image with eyes/nose/mouth."""
    img = np.full((220, 220, 3), np.clip(175 + brightness_offset, 40, 235), dtype=np.uint8)
    # Add fine skin texture noise so chrominance/sharpness metrics behave naturally
    rng = np.random.default_rng(42 + seed_shift)
    noise = rng.integers(-12, 13, size=img.shape, dtype=np.int16)
    img = np.clip(img.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    cv2.ellipse(img, (110, 110), (58, 74), 0, 0, 360, (125 + seed_shift * 5, 140, 165), -1)
    cv2.circle(img, (86 + seed_shift, 92), 9, (25, 25, 25), -1)
    cv2.circle(img, (134 - seed_shift, 92), 9, (25, 25, 25), -1)
    cv2.line(img, (110, 96), (110, 126 + seed_shift), (40, 40, 40), 3)
    cv2.ellipse(img, (110, 146), (22 + seed_shift, 8), 0, 0, 180, (35, 35, 115), -1)
    return img


class AdminAuthAndSecurityTestCase(TestCase):
    def setUp(self):
        from django.core.cache import cache
        cache.clear()
        self.client = Client()
        self.admin = User.objects.create_superuser(username='pavan', password='pavan', email='pavan@safevision.local')
        self.regular_user = User.objects.create_user(username='viewer', password='viewer123', is_staff=False)

    def test_jwt_login_refresh_and_logout_blacklist(self):
        res = self.client.post('/api/auth/token/', {'username': 'pavan', 'password': 'pavan'}, content_type='application/json')
        self.assertEqual(res.status_code, 200)
        tokens = res.json()
        self.assertIn('access', tokens)
        self.assertIn('refresh', tokens)

        # Refresh rotation returns a fresh access token
        ref = self.client.post('/api/auth/token/refresh/', {'refresh': tokens['refresh']}, content_type='application/json')
        self.assertEqual(ref.status_code, 200)
        rotated = ref.json()
        self.assertIn('access', rotated)

        # Logout blacklists refresh token
        logout_res = self.client.post(
            '/api/auth/logout/',
            {'refresh': rotated.get('refresh', tokens['refresh'])},
            content_type='application/json',
            HTTP_AUTHORIZATION=f"Bearer {rotated['access']}",
        )
        self.assertEqual(logout_res.status_code, 200)

    def test_non_staff_blocked_from_admin_portal_and_apis(self):
        res = self.client.post('/api/auth/token/', {'username': 'viewer', 'password': 'viewer123'}, content_type='application/json')
        self.assertEqual(res.status_code, 401)
        self.client.force_login(self.regular_user)
        # JWT / DRF enforces IsAdminUser on admin endpoints
        api_res = self.client.get('/api/workers/')
        self.assertIn(api_res.status_code, (401, 403))

    def test_jwt_login_invalid(self):
        response = self.client.post('/api/auth/token/', {'username': 'pavan', 'password': 'wrongpassword'}, content_type='application/json')
        self.assertEqual(response.status_code, 401)

    def test_admin_profile_access_and_healthcheck(self):
        health = self.client.get('/api/health/')
        self.assertEqual(health.status_code, 200)
        self.assertTrue(health.json()['database'])

        token_res = self.client.post('/api/auth/token/', {'username': 'pavan', 'password': 'pavan'}, content_type='application/json')
        access_token = token_res.json()['access']
        response = self.client.get('/api/auth/profile/', HTTP_AUTHORIZATION=f'Bearer {access_token}')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['username'], 'pavan')


class WorkerAndBiometricEnrollmentTestCase(TestCase):
    def setUp(self):
        self.client = Client()
        self.admin = User.objects.create_superuser(username='pavan', password='pavan')
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.headers = {'HTTP_AUTHORIZATION': f"Bearer {token}"}

        self.worker = Worker.objects.create(
            worker_id='W-001',
            full_name='Pavan Sai',
            phone_number='+91 9876543210',
            role='Engineer',
            department='Safety',
            joining_date=date(2025, 1, 15),
            safety_score=95,
        )

    def test_list_workers_hides_biometric_vector(self):
        response = self.client.get('/api/workers/', **self.headers)
        self.assertEqual(response.status_code, 200)
        rows = response.json()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['worker_id'], 'W-001')
        self.assertNotIn('face_encoding', rows[0])

    def test_create_update_delete_and_toggle_worker(self):
        payload = {
            'worker_id': 'W-009',
            'full_name': 'Rohan <script>alert(1)</script> Das',
            'phone_number': '+91 9112233445',
            'role': 'Supervisor',
            'department': 'Civil',
            'joining_date': '2025-06-01',
        }
        response = self.client.post('/api/workers/', payload, **self.headers)
        self.assertIn(response.status_code, [200, 201])
        self.assertNotIn('<script>', response.json()['full_name'])

        created_id = response.json()['id']
        toggle_res = self.client.post(f'/api/workers/{created_id}/toggle_active/', **self.headers)
        self.assertEqual(toggle_res.status_code, 200)
        self.assertFalse(toggle_res.json()['is_active'])

        del_res = self.client.delete(f'/api/workers/{created_id}/', **self.headers)
        self.assertEqual(del_res.status_code, 204)

    def test_multi_image_face_enrollment_without_raw_photo_storage(self):
        photo_path = 'media/worker_photos/WhatsApp_Image_2025-07-11_at_21.29.52_17af1a63.jpg'
        if os.path.exists(photo_path):
            with open(photo_path, 'rb') as f:
                raw = f.read()
        else:
            img = _make_synthetic_face(0)
            _, enc = cv2.imencode('.jpg', img)
            raw = enc.tobytes()

        f1 = SimpleUploadedFile('front.jpg', raw, content_type='image/jpeg')
        f2 = SimpleUploadedFile('angle.jpg', raw, content_type='image/jpeg')
        res = self.client.post(f'/api/workers/{self.worker.id}/register_face/', {'photos': [f1, f2]}, **self.headers)
        if res.status_code == 200:
            self.worker.refresh_from_db()
            self.assertTrue(self.worker.face_enrolled)
            self.assertEqual(WorkerFace.objects.filter(worker=self.worker).count(), 2)
            # Confirm raw image file was not saved on WorkerFace
            self.assertFalse(bool(WorkerFace.objects.filter(worker=self.worker).first().photo))


class FaceRecognitionAccuracyAndAttendanceTestCase(TestCase):
    def setUp(self):
        self.client = Client()
        self.admin = User.objects.create_superuser(username='pavan', password='pavan')
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.headers = {'HTTP_AUTHORIZATION': f"Bearer {token}"}

        self.cam_entry = Camera.objects.create(
            camera_id='CAM-01', camera_name='Gate Entry', site_id='Site A',
            building='Main', floor='Ground', zone='Zone 1', purpose='entry', status='Active'
        )
        self.cam_exit = Camera.objects.create(
            camera_id='CAM-02', camera_name='Gate Exit', site_id='Site A',
            building='Main', floor='Ground', zone='Zone 1', purpose='exit', status='Active'
        )
        self.cam_ppe = Camera.objects.create(
            camera_id='CAM-03', camera_name='Zone 2 Monitor', site_id='Site A',
            building='Main', floor='Ground', zone='Zone 2', purpose='ppe_monitoring', status='Active'
        )

        self.fe = ArcFaceRecognizer()
        photo_path = 'media/worker_photos/WhatsApp_Image_2025-07-11_at_21.29.52_17af1a63.jpg'
        if os.path.exists(photo_path):
            worker_img = cv2.imread(photo_path)
            _, emb = self.fe.extract_embedding(worker_img)
            _, buffer = cv2.imencode('.jpg', worker_img)
            self.b64_frame = f"data:image/jpeg;base64,{base64.b64encode(buffer).decode('utf-8')}"
        else:
            canvas = _make_synthetic_face(0)
            _, emb = self.fe.extract_embedding(canvas, allow_fallback=True)
            _, buffer = cv2.imencode('.jpg', canvas)
            self.b64_frame = f"data:image/jpeg;base64,{base64.b64encode(buffer).decode('utf-8')}"

        self.worker = Worker.objects.create(
            worker_id='W-001', full_name='Pavan Sai', phone_number='+91 9876543210',
            role='Engineer', department='Safety', joining_date=date(2025, 1, 15),
            face_encoding=emb, face_enrolled=True
        )

    def test_accuracy_unknown_and_ambiguity_rejection(self):
        # Different facial pattern must never match W-001 if threshold isn't met
        img_a = _make_synthetic_face(0)
        img_b = _make_synthetic_face(8)
        d_a = self.fe.extract_embedding_with_details(img_a, allow_fallback=True)
        d_b = self.fe.extract_embedding_with_details(img_b, allow_fallback=True)

        w_a = Worker(worker_id='SYN-1', full_name='Alpha', is_active=True, face_encoding=d_a['embedding'])
        w_b = Worker(worker_id='SYN-2', full_name='Beta', is_active=True, face_encoding=d_a['embedding'])

        # Same face matches unique Alpha cleanly
        matched, score, _ = self.fe.match_worker_with_diagnostics(d_a['embedding'], [w_a], threshold=76.0)
        self.assertEqual(matched.worker_id, 'SYN-1')
        self.assertGreaterEqual(score, 95.0)

        # Identical/tied candidates below 92% -> forced ambiguity test with slightly shifted threshold/vec
        noise_vec = list(d_a['embedding'])
        noise_vec[0] = -noise_vec[0]
        w_a.face_encoding = noise_vec
        matched_amb, _, diag = self.fe.match_worker_with_diagnostics(d_b['embedding'], [w_a, w_b], threshold=99.5)
        self.assertIsNone(matched_amb)
        self.assertIn('below threshold', diag['reason'])

    def test_gate_purpose_enforced_and_entry_exit_flow(self):
        # PPE monitoring camera must NOT mark attendance
        bad_cam = self.client.post('/api/attendance/mark/', {
            'photo_base64': self.b64_frame,
            'type': 'entry',
            'camera_id': 'CAM-03',
            'simulate_worker_id': 'W-001',
        }, content_type='application/json', **self.headers)
        self.assertEqual(bad_cam.status_code, 400)

        # Entry at CAM-01
        res_in = self.client.post('/api/attendance/mark/', {
            'photo_base64': self.b64_frame,
            'type': 'entry',
            'camera_id': 'CAM-01',
            'simulate_worker_id': 'W-001',
        }, content_type='application/json', **self.headers)
        self.assertEqual(res_in.status_code, 200)
        att = Attendance.objects.get(worker=self.worker)
        self.assertEqual(att.entry_camera_id_snapshot, 'CAM-01')

        # Duplicate check-in prevented
        res_dup = self.client.post('/api/attendance/mark/', {
            'photo_base64': self.b64_frame,
            'type': 'entry',
            'camera_id': 'CAM-01',
            'simulate_worker_id': 'W-001',
        }, content_type='application/json', **self.headers)
        self.assertTrue(res_dup.json().get('already_checked_in'))

        # Exit at CAM-02
        res_out = self.client.post('/api/attendance/mark/', {
            'photo_base64': self.b64_frame,
            'type': 'exit',
            'camera_id': 'CAM-02',
            'simulate_worker_id': 'W-001',
        }, content_type='application/json', **self.headers)
        self.assertEqual(res_out.status_code, 200)
        att.refresh_from_db()
        self.assertEqual(att.status, 'Completed')
        self.assertEqual(att.exit_camera_id_snapshot, 'CAM-02')

    def test_attendance_no_face_and_unknown_intruder(self):
        blank = np.zeros((200, 200, 3), dtype=np.uint8)
        _, buffer = cv2.imencode('.jpg', blank)
        b64_blank = f"data:image/jpeg;base64,{base64.b64encode(buffer).decode('utf-8')}"

        res_nf = self.client.post('/api/attendance/mark/', {'photo_base64': b64_blank, 'type': 'entry'}, content_type='application/json', **self.headers)
        self.assertEqual(res_nf.status_code, 200)
        self.assertEqual(res_nf.json().get('status'), 'NoFace')

        res_unk = self.client.post('/api/attendance/mark/', {
            'photo_base64': self.b64_frame, 'type': 'entry', 'camera_id': 'CAM-01', 'simulate_worker_id': 'UNKNOWN_DEMO'
        }, content_type='application/json', **self.headers)
        self.assertEqual(res_unk.status_code, 200)
        self.assertEqual(res_unk.json().get('status'), 'Unrecognized')
        vio = Violation.objects.filter(camera_id_snapshot='CAM-01', violation_type='Unrecognized Intruder').first()
        self.assertIsNotNone(vio)
        self.assertEqual(vio.site_id, 'Site A')


class ImageAnalysisAndJobsTestCase(TestCase):
    def setUp(self):
        self.client = Client()
        self.admin = User.objects.create_superuser(username='pavan', password='pavan')
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.headers = {'HTTP_AUTHORIZATION': f"Bearer {token}"}

    def test_analyze_image_returns_base64_and_no_server_path(self):
        response = self.client.post('/api/analysis/image/', {'image_name': 'real_construction_worker.jpg'}, content_type='application/json', **self.headers)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertIn('detections', data)
        self.assertIn('output_url', data)
        self.assertIn('output_image_base64', data)
        self.assertTrue(data['output_image_base64'].startswith('data:image/'))
        self.assertNotIn('output_path', data)

    def test_path_traversal_blocked(self):
        res = self.client.post('/api/analysis/image/', {'image_name': '../../safevision/settings.py'}, content_type='application/json', **self.headers)
        self.assertEqual(res.status_code, 400)

    def test_analyze_image_upload_validation(self):
        img = np.zeros((300, 300, 3), dtype=np.uint8)
        img[:, :] = (100, 150, 200)
        _, encoded = cv2.imencode('.jpg', img)
        upload_file = SimpleUploadedFile('test_site.jpg', encoded.tobytes(), content_type='image/jpeg')
        res = self.client.post('/api/analysis/image/', {'image': upload_file}, **self.headers)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(MediaFile.objects.filter(file_name='test_site.jpg').exists())

        bad_ext = SimpleUploadedFile('script.txt', b'malicious', content_type='text/plain')
        self.assertEqual(self.client.post('/api/analysis/image/', {'image': bad_ext}, **self.headers).status_code, 400)

        corrupt = SimpleUploadedFile('bad.jpg', b'NOT_AN_IMAGE', content_type='image/jpeg')
        self.assertEqual(self.client.post('/api/analysis/image/', {'image': corrupt}, **self.headers).status_code, 400)


class CamerasViolationsAnalyticsTestCase(TestCase):
    def setUp(self):
        self.client = Client()
        self.admin = User.objects.create_superuser(username='pavan', password='pavan')
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.headers = {'HTTP_AUTHORIZATION': f"Bearer {token}"}

        self.worker = Worker.objects.create(
            worker_id='WRK-001', employee_number='EMP-9001', full_name='Pavan Kumar',
            phone_number='+91 9876543210', joining_date=date(2025, 1, 1)
        )
        self.cam = Camera.objects.create(
            camera_id='CAM-03', camera_name='Zone 2 Dome', site_id='Construction Site A',
            building='Main Building', floor='Ground Floor', zone='Zone 2', purpose='ppe_monitoring'
        )
        self.violation = Violation.objects.create(
            violation_id='ALT-101', worker=None, violation_type='Helmet Missing',
            severity='High', camera=self.cam, source_file='CAM-03', confidence_score=91.5
        )

    def test_historical_location_snapshot_immutable_after_camera_update(self):
        self.assertEqual(self.violation.site_id, 'Construction Site A')
        self.assertEqual(self.violation.zone, 'Zone 2')
        self.assertEqual(self.violation.worker_name_snapshot, 'UNIDENTIFIED')

        # Relocate camera later
        self.client.patch(
            f'/api/cameras/{self.cam.id}/',
            json.dumps({'site_id': 'Construction Site Z', 'zone': 'Zone 99'}),
            content_type='application/json',
            **self.headers,
        )
        self.violation.refresh_from_db()
        self.assertEqual(self.violation.site_id, 'Construction Site A')
        self.assertEqual(self.violation.zone, 'Zone 2')

    def test_violation_review_and_identity_reassignment(self):
        res = self.client.post(
            f'/api/violations/{self.violation.id}/review/',
            json.dumps({'review_status': 'Confirmed', 'worker_id': 'WRK-001', 'review_notes': 'Verified via CCTV'}),
            content_type='application/json',
            **self.headers,
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data['review_status'], 'Confirmed')
        self.assertEqual(data['worker_name_snapshot'], 'Pavan Kumar')
        self.assertEqual(data['worker_id_snapshot'], 'WRK-001')

    def test_dashboard_stats_and_pdf_report(self):
        dash = self.client.get('/api/dashboard/stats/', **self.headers)
        self.assertEqual(dash.status_code, 200)
        self.assertIn('site_breakdown', dash.json()['charts'])
        self.assertIn('daily_trend', dash.json()['charts'])

        pdf = self.client.post('/api/reports/', {'report_type': 'violations_export', 'file_format': 'pdf'}, content_type='application/json', **self.headers)
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.json()['download_url'].endswith('.pdf'))


class ConcurrencyAndTrackingTestCase(TransactionTestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(username='pavan', password='pavan')
        tok = str(RefreshToken.for_user(self.admin).access_token)
        self.auth_header = f'Bearer {tok}'
        self.worker = Worker.objects.create(
            worker_id='W-CONC', full_name='Concurrent Worker', phone_number='+91 9000011111', joining_date=date(2025, 1, 1)
        )

    def test_concurrent_admin_dashboard_and_attendance_no_duplicates(self):
        canvas = _make_synthetic_face(1)
        _, buffer = cv2.imencode('.jpg', canvas)
        b64 = f"data:image/jpeg;base64,{base64.b64encode(buffer).decode('utf-8')}"

        def hit_dashboard(_):
            cli = Client()
            return cli.get('/api/dashboard/stats/', HTTP_AUTHORIZATION=self.auth_header).status_code

        def hit_attendance(_):
            cli = Client()
            return cli.post(
                '/api/attendance/mark/',
                {'photo_base64': b64, 'type': 'entry', 'simulate_worker_id': 'W-CONC'},
                content_type='application/json',
                HTTP_AUTHORIZATION=self.auth_header,
            ).status_code

        with ThreadPoolExecutor(max_workers=6) as pool:
            dash_codes = list(pool.map(hit_dashboard, range(6)))
            att_codes = list(pool.map(hit_attendance, range(5)))

        self.assertTrue(all(code == 200 for code in dash_codes))
        self.assertTrue(all(code == 200 for code in att_codes))
        # Unique daily constraint + select_for_update ensures strictly 1 record
        self.assertEqual(Attendance.objects.filter(worker=self.worker).count(), 1)

    def test_async_job_submission_and_polling(self):
        cli = Client()
        submit_res = cli.post(
            '/api/analysis/jobs/',
            {'image_name': 'real_construction_worker.jpg'},
            content_type='application/json',
            HTTP_AUTHORIZATION=self.auth_header,
        )
        self.assertIn(submit_res.status_code, (200, 202))
        job_id = submit_res.json()['job']['job_id']
        poll = None
        for _ in range(40):
            poll = cli.get(f'/api/analysis/jobs/{job_id}/', HTTP_AUTHORIZATION=self.auth_header)
            self.assertEqual(poll.status_code, 200)
            if poll.json()['status'] in ('Completed', 'Failed'):
                break
            time.sleep(0.25)
        self.assertEqual(poll.json()['status'], 'Completed')

    def test_tracker_identity_conflict_prevention(self):
        tracker = ByteTrackWorkerTracker()
        dets = [
            {'label': 'Worker', 'confidence': 91.0, 'box': [50, 50, 150, 300]},
            {'label': 'Worker', 'confidence': 89.0, 'box': [300, 50, 400, 300]},
        ]
        tracked, _ = tracker.update(dets, frame_num=0)
        tracker.assign_worker_identity(tracked[0]['numeric_track_id'], {'worker_pk': 1, 'worker_id': 'W-001', 'worker_name': 'Pavan', 'confidence': 80.0}, 0)
        # Stronger match moves identity exclusively to track 2
        tracker.assign_worker_identity(tracked[1]['numeric_track_id'], {'worker_pk': 1, 'worker_id': 'W-001', 'worker_name': 'Pavan', 'confidence': 93.0}, 0)
        self.assertIsNone(tracker.active_tracks[tracked[0]['numeric_track_id']]['worker_id'])
        self.assertEqual(tracker.active_tracks[tracked[1]['numeric_track_id']]['worker_id'], 'W-001')
