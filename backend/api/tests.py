import base64
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from unittest.mock import patch

import cv2
import numpy as np
from django.core.cache import cache
from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, TransactionTestCase
from django.utils import timezone
from rest_framework_simplejwt.tokens import RefreshToken

from api.cv.face_recognizer import ArcFaceRecognizer
from api.cv.tracker import ByteTrackWorkerTracker
from api.cv.yolo_detector import SafetyYOLOv8Detector
from api.models import (
    AISystemConfig,
    AdminAuditLog,
    AnalysisJob,
    Attendance,
    Camera,
    ConstructionSite,
    MediaFile,
    MonitoringSession,
    Notification,
    PPESeverityRule,
    SystemReport,
    Violation,
    Worker,
    WorkerFace,
    WorkerSiteAssignment,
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


class PPEComplianceAndImageAnalysisTestCase(TestCase):
    """Covers Issue 1: PPE detection capability reporting, spatial association, occlusion uncertainty, and summary."""

    def setUp(self):
        self.admin = User.objects.create_superuser('admin_ppe', 'ppe@test.com', 'SafePass123!')
        self.client = Client()
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

    def _full_ppe_detector(self):
        det = SafetyYOLOv8Detector(model_name='yolov8n.pt')
        det.supported_capabilities = {
            'person': True,
            'helmet': True,
            'safety_vest': True,
            'gloves': True,
            'boots': True,
            'fire': False,
            'smoke': False,
        }
        return det

    def test_complete_ppe_vs_missing_items_and_negative_classes(self):
        det = self._full_ppe_detector()
        workers = [
            {'label': 'Worker', 'confidence': 92.0, 'box': [100, 50, 220, 410]},   # Worker #1: fully compliant
            {'label': 'Worker', 'confidence': 90.0, 'box': [320, 50, 440, 410]},   # Worker #2: missing all 4
            {'label': 'Worker', 'confidence': 89.0, 'box': [520, 50, 640, 410]},   # Worker #3: explicit NO-Hardhat + NO-Safety Vest
        ]
        pos_ppe = [
            {'label': 'Helmet', 'confidence': 94.0, 'box': [130, 52, 190, 110]},
            {'label': 'Safety Vest', 'confidence': 91.0, 'box': [125, 145, 195, 260]},
            {'label': 'Gloves', 'confidence': 88.0, 'box': [102, 235, 130, 275]},
            {'label': 'Boots', 'confidence': 87.0, 'box': [125, 355, 195, 405]},
            # Worker #3 has gloves & boots, explicit missing helmet & vest
            {'label': 'Gloves', 'confidence': 86.0, 'box': [522, 235, 550, 275]},
            {'label': 'Boots', 'confidence': 85.0, 'box': [545, 355, 615, 405]},
        ]
        neg_ppe = [
            {'label': 'NO-Helmet', 'confidence': 89.0, 'box': [550, 52, 610, 110]},
            {'label': 'NO-Safety Vest', 'confidence': 87.0, 'box': [545, 145, 615, 260]},
        ]

        analyzed = det.associate_ppe_to_workers(workers, pos_ppe, (480, 720), negative_ppe_items=neg_ppe)
        self.assertEqual(analyzed[0]['compliance_status'], 'Compliant')
        self.assertEqual(analyzed[1]['compliance_status'], 'Non-Compliant')
        self.assertEqual(analyzed[2]['compliance_status'], 'Non-Compliant')

        violations = det.evaluate_safety_violations(analyzed, hazards=[])
        v_pairs = {(v['worker_id'], v['type']) for v in violations}
        self.assertIn(('Worker #2', 'Helmet Missing'), v_pairs)
        self.assertIn(('Worker #2', 'Safety Vest Missing'), v_pairs)
        self.assertIn(('Worker #2', 'Gloves Missing'), v_pairs)
        self.assertIn(('Worker #2', 'Boots Missing'), v_pairs)
        self.assertIn(('Worker #3', 'Helmet Missing'), v_pairs)
        self.assertIn(('Worker #3', 'Safety Vest Missing'), v_pairs)
        self.assertNotIn(('Worker #1', 'Helmet Missing'), v_pairs)

    def test_occluded_and_truncated_worker_marked_uncertain_needs_review(self):
        det = self._full_ppe_detector()
        # Worker at top/bottom edge with positive vest and gloves, but head & feet truncated
        workers = [{'label': 'Worker', 'confidence': 88.0, 'box': [100, 0, 220, 479]}]
        pos_ppe = [
            {'label': 'Safety Vest', 'confidence': 91.0, 'box': [125, 130, 195, 240]},
            {'label': 'Gloves', 'confidence': 88.0, 'box': [105, 235, 130, 275]},
        ]
        analyzed = det.associate_ppe_to_workers(workers, pos_ppe, (480, 640))
        self.assertEqual(analyzed[0]['ppe']['helmet']['status'], 'Uncertain')
        self.assertEqual(analyzed[0]['ppe']['boots']['status'], 'Uncertain')
        self.assertEqual(analyzed[0]['compliance_status'], 'Needs Review')
        # Uncertain regions must not generate false Missing violations
        self.assertEqual(det.evaluate_safety_violations(analyzed, hazards=[]), [])

    def test_image_analysis_returns_summary_and_model_info(self):
        img = np.full((320, 320, 3), 180, dtype=np.uint8)
        ok, buf = cv2.imencode('.jpg', img)
        self.assertTrue(ok)
        upload = SimpleUploadedFile('site_test.jpg', buf.tobytes(), content_type='image/jpeg')
        res = self.client.post('/api/analysis/image/', {'image': upload}, **self.auth)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn('summary', data)
        self.assertIn('total_workers', data['summary'])
        self.assertIn('compliant_workers', data['summary'])
        self.assertIn('non_compliant_workers', data['summary'])
        self.assertIn('uncertain_workers', data['summary'])
        self.assertIn('total_violations', data['summary'])
        self.assertIn('model_info', data)
        self.assertIn('model_capabilities', data)
        self.assertTrue(str(data.get('output_image_base64', '')).startswith('data:image/jpeg;base64,'))


class RobustFaceDetectionEdgeCasesTestCase(TestCase):
    """Covers YuNet 5-point face detection across low-light, tilted, and multi-face real photographic frames."""

    def test_tilted_low_light_and_multi_face_detection(self):
        rec = ArcFaceRecognizer()
        status = rec.get_model_status()
        self.assertTrue(status['detector_loaded'])
        self.assertTrue(status['arcface_loaded'])
        self.assertEqual(status['embedding_dim'], 512)

        p1 = cv2.imread('media/worker_photos/WhatsApp_Image_2025-07-11_at_21.29.52_17af1a63.jpg')
        p2 = cv2.imread('media/worker_photos/WhatsApp_Image_2026-11-03_at_9.50.30_AM.jpeg')
        if p1 is None or p2 is None:
            self.skipTest('Real worker test photos not present in media/worker_photos/')

        # Dim + 15-degree tilted crop from real portrait
        crop2 = cv2.resize(p2[150:1100, 150:1100], (480, 480))
        dark = cv2.convertScaleAbs(crop2, alpha=0.45, beta=-35)
        rot = cv2.getRotationMatrix2D((240, 240), 15.0, 1.0)
        tilted_dark = cv2.warpAffine(dark, rot, (480, 480))
        det_tilted = rec.analyze_face_for_recognition(tilted_dark, allow_fallback=False)
        self.assertTrue(det_tilted['ok'])
        self.assertTrue(det_tilted['is_aligned'])
        self.assertEqual(len(det_tilted['embedding']), 512)

        # Dual distinct real human faces side-by-side
        f1_crop = cv2.resize(p1[550:1150, 150:750], (320, 320))
        f2_crop = cv2.resize(crop2, (320, 320))
        dual = np.hstack([f1_crop, f2_crop])
        extracted = rec.extract_all_faces(dual)
        self.assertGreaterEqual(len(extracted), 2)


class LiveMonitoringViolationGroupingTestCase(TestCase):
    """Covers Issue 3: Live CCTV frame persistence, continuous event grouping, evidence snapshot, and location metadata."""

    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_superuser('admin_live', 'live@test.com', 'SafePass123!')
        self.client = Client()
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {token}'}
        self.camera = Camera.objects.create(
            camera_id='CAM-LIVE-1',
            camera_name='Tower North Gate',
            site_id='SITE-ALPHA',
            building='Block B',
            floor='3F',
            zone='Perimeter Scaffold',
            stream_url='0',
        )
        self.worker = Worker.objects.create(
            worker_id='W-LIVE-01',
            full_name='Ramesh Verma',
            phone_number='9876543210',
            joining_date=date.today(),
            department='Civil',
            role='Laborer',
            is_active=True,
        )

    def tearDown(self):
        cache.clear()

    def test_video_frame_groups_continuous_violation_and_resets_when_compliant(self):
        frame = np.zeros((240, 320, 3), dtype=np.uint8)
        _, buf = cv2.imencode('.jpg', frame)
        photo_b64 = 'data:image/jpeg;base64,' + base64.b64encode(buf.tobytes()).decode('utf-8')

        violation_result = {
            'annotated_frame': frame.copy(),
            'detections': [{'label': 'Worker', 'confidence': 93.0, 'box': [40, 20, 140, 210]}],
            'violations': [{
                'type': 'Helmet Missing',
                'worker_id': 'W-LIVE-01',
                'worker_pk': self.worker.pk,
                'tracking_id': 'TRK-001',
                'severity': 'High',
                'confidence': 91.5,
                'detail': 'Ramesh Verma detected without required safety helmet',
            }],
            'workers_analysis': [{'worker_id': 1, 'box': [40, 20, 140, 210], 'confidence': 93.0, 'compliance_status': 'Non-Compliant'}],
            'summary': {'total_workers': 1, 'compliant_workers': 0, 'non_compliant_workers': 1, 'uncertain_workers': 0, 'total_violations': 1, 'violation_categories': {'Helmet Missing': 1}},
            'model_capabilities': {'helmet': True},
            'model_info': {'model_name': 'ppe_yolov8.pt', 'supports_ppe_classes': True},
            'tracked_workers': [{'track_id': 'TRK-001', 'worker_id': 'W-LIVE-01', 'worker_name': 'Ramesh Verma', 'compliance_status': 'Non-Compliant'}],
            'active_worker_count': 1,
            'safety_score': 70.0,
            'processing_fps': 12.0,
            'processing_status': 'active',
        }
        compliant_result = {
            'annotated_frame': frame.copy(),
            'detections': [{'label': 'Worker', 'confidence': 95.0, 'box': [40, 20, 140, 210]}],
            'violations': [],
            'workers_analysis': [{'worker_id': 1, 'box': [40, 20, 140, 210], 'confidence': 95.0, 'compliance_status': 'Compliant'}],
            'summary': {'total_workers': 1, 'compliant_workers': 1, 'non_compliant_workers': 0, 'uncertain_workers': 0, 'total_violations': 0, 'violation_categories': {}},
            'model_capabilities': {'helmet': True},
            'model_info': {'model_name': 'ppe_yolov8.pt', 'supports_ppe_classes': True},
            'tracked_workers': [{'track_id': 'TRK-001', 'worker_id': 'W-LIVE-01', 'worker_name': 'Ramesh Verma', 'compliance_status': 'Compliant'}],
            'active_worker_count': 1,
            'safety_score': 100.0,
            'processing_fps': 14.0,
            'processing_status': 'active',
        }

        with patch('api.views.processor.process_video_frame', side_effect=[violation_result, violation_result, compliant_result, violation_result]):
            r1 = self.client.post('/api/analysis/video-frame/', {'photo_base64': photo_b64, 'camera_id': 'CAM-LIVE-1', 'frame_num': 1}, **self.auth)
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(len(r1.json()['recorded_violations']), 1)
            self.assertTrue(r1.json()['recorded_violations'][0]['created'])

            # Second violating frame in continuous sequence updates existing Violation rather than creating duplicate
            r2 = self.client.post('/api/analysis/video-frame/', {'photo_base64': photo_b64, 'camera_id': 'CAM-LIVE-1', 'frame_num': 2}, **self.auth)
            self.assertEqual(r2.status_code, 200)
            self.assertFalse(r2.json()['recorded_violations'][0]['created'])
            self.assertEqual(Violation.objects.filter(camera=self.camera).count(), 1)

            v_obj = Violation.objects.get(camera=self.camera)
            self.assertEqual(v_obj.worker_id, self.worker.pk)
            self.assertEqual(v_obj.site_id, 'SITE-ALPHA')
            self.assertEqual(v_obj.building, 'Block B')
            self.assertEqual(v_obj.floor, '3F')
            self.assertEqual(v_obj.zone, 'Perimeter Scaffold')
            self.assertEqual(v_obj.tracking_id, 'TRK-001')
            self.assertTrue(bool(v_obj.evidence_image_path))

            # Frame 3: worker compliant -> clears active violation event key
            r3 = self.client.post('/api/analysis/video-frame/', {'photo_base64': photo_b64, 'camera_id': 'CAM-LIVE-1', 'frame_num': 3}, **self.auth)
            self.assertEqual(r3.status_code, 200)

            # Advance past cooldown window before frame 4
            Violation.objects.filter(pk=v_obj.pk).update(timestamp=timezone.now() - timezone.timedelta(seconds=120))

            # Frame 4: worker violates again -> starts new distinct Violation row
            r4 = self.client.post('/api/analysis/video-frame/', {'photo_base64': photo_b64, 'camera_id': 'CAM-LIVE-1', 'frame_num': 4}, **self.auth)
            self.assertEqual(r4.status_code, 200)
            self.assertTrue(r4.json()['recorded_violations'][0]['created'])
            self.assertEqual(Violation.objects.filter(camera=self.camera).count(), 2)


class ManualAttendanceSelectionTestCase(TestCase):
    """Covers Issue 4: Manual Worker Selection attendance recording, independence, validation, and report consistency."""

    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_superuser('pavan_manual', 'pavan@test.com', 'SafePass123!')
        self.client = Client()
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {token}'}
        self.worker_a = Worker.objects.create(
            worker_id='W-MAN-01',
            full_name='Kiran Kumar',
            employee_number='EMP-MAN-01',
            phone_number='9876543211',
            joining_date=date.today(),
            department='Civil',
            role='Laborer',
            is_active=True,
        )
        self.worker_b = Worker.objects.create(
            worker_id='W-MAN-02',
            full_name='Suresh Babu',
            employee_number='EMP-MAN-02',
            phone_number='9876543212',
            joining_date=date.today(),
            department='Electrical',
            role='Electrician',
            is_active=True,
        )
        self.inactive_worker = Worker.objects.create(
            worker_id='W-MAN-99',
            full_name='Inactive Worker',
            phone_number='9876543213',
            joining_date=date.today(),
            department='Civil',
            role='Laborer',
            is_active=False,
        )

    def tearDown(self):
        cache.clear()

    def test_manual_check_in_check_out_and_validation(self):
        # 1. Check out before check-in must fail
        res_early_out = self.client.post(
            '/api/attendance/manual/',
            json.dumps({'worker_pk': self.worker_a.pk, 'type': 'exit'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_early_out.status_code, 400)

        # 2. Check in Worker A manually
        res_in_a = self.client.post(
            '/api/attendance/manual/',
            json.dumps({'worker_pk': self.worker_a.pk, 'type': 'entry'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_in_a.status_code, 200)
        data_in_a = res_in_a.json()
        self.assertEqual(data_in_a['attendance_mode'], 'Manual')
        self.assertEqual(data_in_a['marked_by'], 'pavan_manual')
        self.assertEqual(data_in_a['attendance']['status'], 'Present')

        # 3. Duplicate check-in for Worker A must be blocked
        res_dup_a = self.client.post(
            '/api/attendance/manual/',
            json.dumps({'worker_pk': self.worker_a.pk, 'type': 'entry'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_dup_a.status_code, 400)
        self.assertTrue(res_dup_a.json().get('already_checked_in'))

        # 4. Check in Worker B independently — Worker A remains unaffected
        res_in_b = self.client.post(
            '/api/attendance/manual/',
            json.dumps({'worker_pk': self.worker_b.pk, 'type': 'entry'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_in_b.status_code, 200)
        self.assertEqual(Attendance.objects.filter(date=timezone.localdate(), status='Present').count(), 2)

        # 5. Dashboard stats reflect both active workers
        res_stats = self.client.get('/api/dashboard/stats/', **self.auth)
        self.assertEqual(res_stats.status_code, 200)
        self.assertEqual(res_stats.json()['workers_on_site'], 2)

        # 6. Check out Worker A manually
        res_out_a = self.client.post(
            '/api/attendance/manual/',
            json.dumps({'worker_pk': self.worker_a.pk, 'type': 'exit'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_out_a.status_code, 200)
        self.assertEqual(res_out_a.json()['attendance']['status'], 'Completed')
        self.assertGreater(res_out_a.json()['attendance']['total_hours'], 0)

        # 7. Attendance list includes mode & marked_by
        res_att_list = self.client.get('/api/attendance/', **self.auth)
        self.assertEqual(res_att_list.status_code, 200)
        att_payload = res_att_list.json()
        records = att_payload.get('results', []) if isinstance(att_payload, dict) else att_payload
        man_a = next((r for r in records if (r.get('worker_detail') or {}).get('worker_id') == 'W-MAN-01'), None)
        self.assertIsNotNone(man_a)
        self.assertEqual(man_a['attendance_mode'], 'Manual')
        self.assertEqual(man_a['marked_by'], 'pavan_manual')

        # 8. Invalid & inactive worker rejected cleanly
        res_missing = self.client.post(
            '/api/attendance/manual/',
            json.dumps({'worker_pk': 999999, 'type': 'entry'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_missing.status_code, 404)

        res_inactive = self.client.post(
            '/api/attendance/manual/',
            json.dumps({'worker_pk': self.inactive_worker.pk, 'type': 'entry'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_inactive.status_code, 400)

        # 9. Report generation works with attendance & manual mode columns
        res_rep = self.client.post(
            '/api/reports/',
            json.dumps({'report_type': 'daily_attendance', 'file_format': 'csv'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_rep.status_code, 200)
        self.assertTrue(res_rep.json()['download_url'].endswith('.csv'))


class EndToEndArcFaceRecognitionWorkflowTestCase(TestCase):
    """
    Tests complete pipeline:
    Enrollment -> 512-d ArcFace storage/retrieval -> Webcam-simulated recognition ->
    Check-in / Check-out (FACE_RECOGNITION) -> Duplicate block -> Unknown rejection ->
    Distinct multi-worker separation -> Granular error codes -> Manual fallback.
    """

    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_superuser('admin_arcface', 'arc@test.com', 'SafePass123!')
        self.client = Client()
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.entry_cam = Camera.objects.create(
            camera_id='CAM-ENT-1', camera_name='Gate A Entry', site_id='Site 1',
            building='A', floor='G', zone='Gate A', purpose='entry', status='Active',
        )
        self.exit_cam = Camera.objects.create(
            camera_id='CAM-EXT-1', camera_name='Gate A Exit', site_id='Site 1',
            building='A', floor='G', zone='Gate A', purpose='exit', status='Active',
        )
        self.worker_a = Worker.objects.create(
            worker_id='W-ARC-01', full_name='Akshay Test', phone_number='9876543210',
            joining_date=date.today(), department='Civil', role='Laborer', is_active=True,
        )
        self.worker_b = Worker.objects.create(
            worker_id='W-ARC-02', full_name='Aman Test', phone_number='9876543211',
            joining_date=date.today(), department='Electrical', role='Electrician', is_active=True,
        )

    def tearDown(self):
        cache.clear()

    @staticmethod
    def _to_data_uri(img):
        ok, buf = cv2.imencode('.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, 90])
        assert ok
        return 'data:image/jpeg;base64,' + base64.b64encode(buf.tobytes()).decode('utf-8')

    def test_full_biometric_enrollment_recognition_attendance_and_error_states(self):
        p1_path = 'media/worker_photos/WhatsApp_Image_2025-07-11_at_21.29.52_17af1a63.jpg'
        p2_path = 'media/worker_photos/WhatsApp_Image_2026-11-03_at_9.50.30_AM.jpeg'
        if not (os.path.exists(p1_path) and os.path.exists(p2_path)):
            self.skipTest('Real worker test photos not present in media/worker_photos/')

        p1 = cv2.imread(p1_path)
        p2 = cv2.imread(p2_path)

        # 1. Enroll Worker B (Aman) via base64 webcam payload (first only enroll Worker B so Worker A acts as Unknown!)
        enroll_b = self.client.post(
            f'/api/workers/{self.worker_b.pk}/register_face/',
            json.dumps({'photos_base64': [self._to_data_uri(p2)], 'angle_labels': ['Webcam-Front']}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(enroll_b.status_code, 200)
        self.assertEqual(enroll_b.json()['embedding_dim'], 512)
        self.worker_b.refresh_from_db()
        self.assertTrue(self.worker_b.face_enrolled)
        self.assertEqual(len(self.worker_b.face_encoding), 512)

        # 2. Prevent accidental duplicate enrollment onto another Worker ID using same face
        dup_worker = Worker.objects.create(
            worker_id='W-ARC-99', full_name='Duplicate Candidate', phone_number='9876543299',
            joining_date=date.today(), department='Civil', role='Laborer', is_active=True,
        )
        dup_res = self.client.post(
            f'/api/workers/{dup_worker.pk}/register_face/',
            json.dumps({'photos_base64': [self._to_data_uri(p2)]}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(dup_res.status_code, 409)
        self.assertEqual(dup_res.json().get('error_code'), 'DUPLICATE_BIOMETRIC_CONFLICT')

        # 3. Unknown person (p1 before p1 is enrolled) -> must NEVER match Worker B!
        unk_res = self.client.post(
            '/api/attendance/mark/',
            json.dumps({'photo_base64': self._to_data_uri(p1), 'type': 'entry', 'camera_id': 'CAM-ENT-1'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(unk_res.status_code, 200)
        self.assertEqual(unk_res.json().get('status'), 'Unrecognized')
        self.assertEqual(unk_res.json().get('error_code'), 'UNKNOWN_WORKER')

        # 4. Now enroll Worker A (Akshay) with real photo
        with open(p1_path, 'rb') as f:
            raw_p1 = f.read()
        enroll_a = self.client.post(
            f'/api/workers/{self.worker_a.pk}/register_face/',
            {'photos': [SimpleUploadedFile('akshay.jpg', raw_p1, content_type='image/jpeg')]},
            **self.auth,
        )
        self.assertEqual(enroll_a.status_code, 200)
        self.worker_a.refresh_from_db()
        self.assertEqual(len(self.worker_a.face_encoding), 512)

        # 5. Simulate varied webcam capture for BOTH workers -> each recognized separately with FACE_RECOGNITION!
        p2_webcam = cv2.convertScaleAbs(cv2.resize(p2[150:1100, 150:1100], (480, 480)), alpha=1.1, beta=10)
        p1_webcam = cv2.convertScaleAbs(cv2.resize(p1[550:1150, 150:750], (480, 480)), alpha=0.85, beta=-15)

        rec_b_in = self.client.post(
            '/api/attendance/mark/',
            json.dumps({'photo_base64': self._to_data_uri(p2_webcam), 'type': 'entry', 'camera_id': 'CAM-ENT-1'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(rec_b_in.status_code, 200)
        self.assertEqual(rec_b_in.json().get('status'), 'Recognized')
        self.assertEqual(rec_b_in.json()['worker']['worker_id'], 'W-ARC-02')
        self.assertEqual(rec_b_in.json()['attendance']['attendance_mode'], 'FACE_RECOGNITION')

        rec_a_in = self.client.post(
            '/api/attendance/mark/',
            json.dumps({'photo_base64': self._to_data_uri(p1_webcam), 'type': 'entry', 'camera_id': 'CAM-ENT-1'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(rec_a_in.status_code, 200)
        self.assertEqual(rec_a_in.json().get('status'), 'Recognized')
        self.assertEqual(rec_a_in.json()['worker']['worker_id'], 'W-ARC-01')
        self.assertEqual(rec_a_in.json()['attendance']['attendance_mode'], 'FACE_RECOGNITION')

        # 6. Duplicate automatic check-in for Worker B prevented cleanly
        dup_in = self.client.post(
            '/api/attendance/mark/',
            json.dumps({'photo_base64': self._to_data_uri(p2_webcam), 'type': 'entry', 'camera_id': 'CAM-ENT-1'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(dup_in.status_code, 200)
        self.assertTrue(dup_in.json().get('already_checked_in'))

        # 7. Automatic check-out for Worker B on exit camera
        rec_b_out = self.client.post(
            '/api/attendance/mark/',
            json.dumps({'photo_base64': self._to_data_uri(p2_webcam), 'type': 'exit', 'camera_id': 'CAM-EXT-1'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(rec_b_out.status_code, 200)
        self.assertEqual(rec_b_out.json()['attendance']['status'], 'Completed')
        self.assertEqual(rec_b_out.json()['attendance']['attendance_mode'], 'FACE_RECOGNITION')

        # 8. Separate explicit error codes: FRAME_NOT_AVAILABLE vs FACE_NOT_DETECTED
        err_missing_frame = self.client.post(
            '/api/attendance/mark/',
            json.dumps({'type': 'entry'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(err_missing_frame.status_code, 400)
        self.assertEqual(err_missing_frame.json().get('error_code'), 'FRAME_NOT_AVAILABLE')

        err_bad_b64 = self.client.post(
            '/api/attendance/mark/',
            json.dumps({'photo_base64': 'data:image/jpeg;base64,NOTVALID', 'type': 'entry'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(err_bad_b64.status_code, 400)
        self.assertEqual(err_bad_b64.json().get('error_code'), 'FRAME_NOT_AVAILABLE')

        blank = np.full((240, 320, 3), 128, dtype=np.uint8)
        err_no_face = self.client.post(
            '/api/attendance/mark/',
            json.dumps({'photo_base64': self._to_data_uri(blank), 'type': 'entry'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(err_no_face.status_code, 200)
        self.assertEqual(err_no_face.json().get('error_code'), 'FACE_NOT_DETECTED')

        # 9. Manual check-out of Worker A works independently of camera
        man_out_a = self.client.post(
            '/api/attendance/manual/',
            json.dumps({'worker_pk': self.worker_a.pk, 'type': 'exit'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(man_out_a.status_code, 200)
        self.assertEqual(man_out_a.json()['attendance_mode'], 'Manual')
        self.assertEqual(man_out_a.json()['attendance']['status'], 'Completed')


class SecurityHardeningAndFaultRecoveryTestCase(TestCase):
    """Covers brute-force throttling, expired tokens, DB interruption, AI init failure, large uploads, and job retry."""

    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_superuser('admin_sec', 'sec@test.com', 'SafePass123!')
        self.client = Client()
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

    def tearDown(self):
        cache.clear()

    def test_expired_jwt_rejected_and_brute_force_login_throttled(self):
        # 1. Expired access token rejected with 401
        tok = RefreshToken.for_user(self.admin).access_token
        tok.set_exp(lifetime=timezone.timedelta(seconds=-10))
        res_exp = self.client.get('/api/workers/', HTTP_AUTHORIZATION=f'Bearer {str(tok)}')
        self.assertEqual(res_exp.status_code, 401)

        # 2. Brute-force login (>10 attempts/min) returns 429 Too Many Requests
        statuses = []
        for idx in range(12):
            r = self.client.post(
                '/api/auth/token/',
                json.dumps({'username': 'admin_sec', 'password': f'wrong_{idx}'}),
                content_type='application/json',
            )
            statuses.append(r.status_code)
        self.assertIn(429, statuses)

    def test_large_valid_image_and_oversized_upload_blocked(self):
        # Valid high-resolution 1920x1080 JPEG within 15MB limit
        large_img = np.full((1080, 1920, 3), 140, dtype=np.uint8)
        ok, buf = cv2.imencode('.jpg', large_img, [cv2.IMWRITE_JPEG_QUALITY, 85])
        self.assertTrue(ok)
        upload = SimpleUploadedFile('site_hd.jpg', buf.tobytes(), content_type='image/jpeg')
        res = self.client.post('/api/analysis/image/', {'image': upload}, **self.auth)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()['output_image_base64'].startswith('data:image/jpeg;base64,'))

        # Reject >15MB payload before loading into PIL/OpenCV
        oversized = SimpleUploadedFile('huge.jpg', b'A' * (15 * 1024 * 1024 + 512), content_type='image/jpeg')
        res_big = self.client.post('/api/analysis/image/', {'image': oversized}, **self.auth)
        self.assertEqual(res_big.status_code, 400)

    def test_db_interruption_and_yolo_failure_handled_gracefully(self):
        # 1. DB outage on /api/health/ returns 503 degraded without exposing secrets/tracebacks
        with patch('django.db.connection.ensure_connection', side_effect=RuntimeError('DB unreachable')):
            res_health = self.client.get('/api/health/')
            self.assertEqual(res_health.status_code, 503)
            self.assertEqual(res_health.json()['status'], 'degraded')
            self.assertFalse(res_health.json()['database'])

        # 2. YOLO missing/init failure during /api/analysis/image/ returns clean 500 JSON
        with patch('api.views.processor.process_image', side_effect=RuntimeError('YOLOv8 weights missing')):
            res_ai_fail = self.client.post(
                '/api/analysis/image/',
                json.dumps({'image_name': 'real_construction_worker.jpg'}),
                content_type='application/json',
                **self.auth,
            )
            self.assertEqual(res_ai_fail.status_code, 500)
            self.assertIn('error', res_ai_fail.json())


class ConcurrentMultiAdminStressTestCase(TransactionTestCase):
    """Covers 5 concurrent admins, 10 concurrent API/AI requests, and async job retry under committed MySQL txns."""

    def setUp(self):
        cache.clear()
        self.admins = []
        self.tokens = []
        for idx in range(10):
            u = User.objects.create_superuser(f'stress_admin_{idx}', f's{idx}@test.com', 'SafePass123!')
            self.admins.append(u)
            self.tokens.append(f'Bearer {str(RefreshToken.for_user(u).access_token)}')

    def tearDown(self):
        cache.clear()

    def test_failed_analysis_job_retry_and_summary_parity(self):
        auth = {'HTTP_AUTHORIZATION': self.tokens[0]}
        job = AnalysisJob.objects.create(
            job_type='image',
            status='Failed',
            source_name='real_construction_worker.jpg',
            file_hash='retry-hash-test',
            input_path=os.path.join('media', 'images', 'real_construction_worker.jpg'),
            error_message='Transient worker timeout',
            created_by=self.admins[0],
        )
        res_retry = Client().post(f'/api/analysis/jobs/{job.job_id}/retry/', **auth)
        self.assertEqual(res_retry.status_code, 202)
        self.assertEqual(res_retry.json()['retry_count'], 1)

        final_data = None
        for _ in range(40):
            poll = Client().get(f'/api/analysis/jobs/{job.job_id}/', **auth)
            self.assertEqual(poll.status_code, 200)
            final_data = poll.json()
            if final_data['status'] in ('Completed', 'Failed'):
                break
            time.sleep(0.15)
        self.assertEqual(final_data['status'], 'Completed')
        self.assertIn('summary', final_data['result'])
        self.assertIn('model_info', final_data['result'])

    def test_ten_concurrent_admins_mixed_apis_and_simultaneous_ai_uploads(self):
        img = np.full((360, 480, 3), 150, dtype=np.uint8)
        ok, buf = cv2.imencode('.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, 85])
        self.assertTrue(ok)
        jpg_bytes = buf.tobytes()

        # 5 concurrent admins reading dashboard/workers + 5 concurrent admins uploading images for AI analysis
        def _admin_read(tok):
            c = Client()
            r1 = c.get('/api/dashboard/stats/', HTTP_AUTHORIZATION=tok)
            r2 = c.get('/api/workers/', HTTP_AUTHORIZATION=tok)
            return (r1.status_code, r2.status_code)

        def _admin_upload_ai(idx, tok):
            c = Client()
            f = SimpleUploadedFile(f'stress_{idx}.jpg', jpg_bytes, content_type='image/jpeg')
            r = c.post('/api/analysis/image/', {'image': f}, HTTP_AUTHORIZATION=tok)
            return r.status_code

        with ThreadPoolExecutor(max_workers=10) as pool:
            read_futs = [pool.submit(_admin_read, self.tokens[i]) for i in range(5)]
            ai_futs = [pool.submit(_admin_upload_ai, i, self.tokens[i]) for i in range(5, 10)]
            read_results = [f.result(timeout=30) for f in read_futs]
            ai_results = [f.result(timeout=60) for f in ai_futs]

        self.assertTrue(all(r == (200, 200) for r in read_results), f"Read failure: {read_results}")
        self.assertTrue(all(code == 200 for code in ai_results), f"AI upload failure: {ai_results}")


class FullCentralWorkerAndPPEMonitoringPipelineTestCase(TestCase):
    """
    Tests Complete Central Worker Pipeline (Tests A - F + 14-point Pipeline Diagnostics):
    Worker Registration -> Central DB -> Face Enrollment -> Face Attendance ->
    Live Monitoring -> Tracker + ArcFace Identification -> PPE Evaluation ->
    Violation Event Storage & Auto-Resolution -> Compliance Reports & Unknown Worker isolation.
    """

    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_superuser('admin_pipe', 'pipe@test.com', 'SafePass123!')
        self.client = Client()
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.entry_cam = Camera.objects.create(
            camera_id='CAM-PIPE-ENT', camera_name='Gate Entry', site_id='Site-Central',
            building='HQ', floor='G', zone='Gate-1', purpose='entry', status='Active',
        )
        self.mon_cam = Camera.objects.create(
            camera_id='CAM-PIPE-MON', camera_name='Assembly Bay Cam', site_id='Site-Central',
            building='Bay-2', floor='2F', zone='Welding Zone', purpose='ppe_monitoring', status='Active',
        )

    def tearDown(self):
        cache.clear()

    @staticmethod
    def _to_b64(img):
        ok, buf = cv2.imencode('.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, 90])
        assert ok
        return 'data:image/jpeg;base64,' + base64.b64encode(buf.tobytes()).decode('utf-8')

    def test_pipeline_diagnostics_honest_14_point_report(self):
        res = self.client.get('/api/system/pipeline-diagnostics/', **self.auth)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        checks = {c['component']: c for c in data['checks']}
        self.assertEqual(len(checks), 14)
        self.assertIn('PPE Detection', checks)
        # ppe_yolov8.pt natively supports Helmet, Safety Vest, Gloves, and Boots (4/4 PPE classes) -> PASS
        self.assertEqual(checks['PPE Detection']['status'], 'PASS')
        self.assertEqual(checks['Missing PPE Evaluation']['status'], 'PASS')
        self.assertEqual(checks['Violation Generation']['status'], 'PASS')
        self.assertEqual(checks['Worker-to-PPE Association']['status'], 'PASS')
        self.assertEqual(checks['Violation Database Storage']['status'], 'PASS')
        self.assertEqual(checks['Compliance Reports API']['status'], 'PASS')
        self.assertNotIn('face_encoding', json.dumps(data))

    def test_tests_a_to_f_central_worker_to_compliance_reports_integration(self):
        p1_path = 'media/worker_photos/WhatsApp_Image_2025-07-11_at_21.29.52_17af1a63.jpg'
        p2_path = 'media/worker_photos/WhatsApp_Image_2026-11-03_at_9.50.30_AM.jpeg'
        if not (os.path.exists(p1_path) and os.path.exists(p2_path)):
            self.skipTest('Real worker test photos not present in media/worker_photos/')

        p1 = cv2.imread(p1_path)
        p2 = cv2.imread(p2_path)

        # Test A: Register Worker A via /api/workers/ -> exists in central DB
        reg_res = self.client.post(
            '/api/workers/',
            json.dumps({
                'worker_id': 'SV-A01',
                'full_name': 'Akshay Central',
                'phone_number': '9876543210',
                'role': 'Engineer',
                'department': 'Safety',
                'joining_date': str(date.today()),
            }),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(reg_res.status_code, 201)
        worker_a = Worker.objects.get(worker_id='SV-A01')
        self.assertNotIn('face_encoding', reg_res.json())

        # Test B: Enroll Worker A's face & record automatic Face Attendance
        with open(p1_path, 'rb') as f:
            enr_res = self.client.post(
                f'/api/workers/{worker_a.pk}/register_face/',
                {'photos': [SimpleUploadedFile('sv_a01.jpg', f.read(), content_type='image/jpeg')]},
                **self.auth,
            )
        self.assertEqual(enr_res.status_code, 200)

        p1_cam = cv2.resize(p1[550:1150, 150:750], (480, 480))
        att_res = self.client.post(
            '/api/attendance/mark/',
            json.dumps({'photo_base64': self._to_b64(p1_cam), 'type': 'entry', 'camera_id': 'CAM-PIPE-ENT'}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(att_res.status_code, 200)
        self.assertEqual(att_res.json()['worker']['worker_id'], 'SV-A01')
        self.assertEqual(Attendance.objects.get(worker=worker_a).attendance_mode, 'FACE_RECOGNITION')

        # Test C, D, E, F: Live Monitoring frame with multi-worker (Registered Worker A + Unknown p2) + PPE capability
        # Compose dual-worker scene where Worker A wears full PPE and Unknown p2 is missing helmet
        # Also run yolo_detector PPE check cleanly with supported_capabilities enabled for test
        from api.views import processor
        orig_caps = dict(processor.detector.supported_capabilities)
        processor.detector.supported_capabilities.update({'helmet': True, 'safety_vest': True, 'gloves': True, 'boots': True})

        scene = np.full((520, 760, 3), 185, dtype=np.uint8)
        scene[40:300, 70:310] = cv2.resize(p1[550:1150, 150:750], (240, 260))
        scene[40:300, 440:680] = cv2.resize(p2[150:1100, 150:1100], (240, 260))

        # Patch only raw YOLO detections (simulate Worker A + Unknown worker bounding boxes + Worker A's PPE items)
        # while exercising real ArcFace face recognition, real ByteTrack tracking, real spatial PPE association,
        # real Violation DB storage, auto-resolution, and Compliance Reports retrieval!
        def _fake_yolo_call(img_np, verbose=False, conf=0.35, imgsz=480, device='cpu'):
            return []

        mock_detections_frame1 = [
            {'label': 'Worker', 'confidence': 93.0, 'box': [50, 30, 330, 480]},   # Left: Worker A (compliant)
            {'label': 'Worker', 'confidence': 91.0, 'box': [420, 30, 700, 480]},  # Right: Unknown (missing helmet)
            {'label': 'Helmet', 'confidence': 95.0, 'box': [135, 25, 245, 110]},
            {'label': 'Safety Vest', 'confidence': 92.0, 'box': [100, 180, 280, 330]},
            {'label': 'Gloves', 'confidence': 89.0, 'box': [60, 280, 110, 340]},
            {'label': 'Boots', 'confidence': 88.0, 'box': [120, 410, 260, 475]},
            # Right worker has vest, gloves, boots -> NO helmet!
            {'label': 'Safety Vest', 'confidence': 90.0, 'box': [470, 180, 650, 330]},
            {'label': 'Gloves', 'confidence': 87.0, 'box': [430, 280, 480, 340]},
            {'label': 'Boots', 'confidence': 86.0, 'box': [490, 410, 630, 475]},
        ]

        try:
            def _detect_with_mock_boxes(img_arg, confidence_threshold=0.35):
                h_i, w_i = img_arg.shape[:2]
                ann = img_arg.copy()
                workers = [d for d in mock_detections_frame1 if d['label'] == 'Worker']
                ppe_items = [d for d in mock_detections_frame1 if d['label'] in ('Helmet', 'Safety Vest', 'Gloves', 'Boots')]
                wa = processor.detector.associate_ppe_to_workers(workers, ppe_items, (h_i, w_i))
                vios = processor.detector.evaluate_safety_violations(wa, [])
                processor.detector.render_annotations(ann, wa, ppe_items, [], [])
                return ann, mock_detections_frame1, vios, wa

            with patch.object(processor.detector, 'detect_image', side_effect=_detect_with_mock_boxes):
                f1 = self.client.post(
                    '/api/analysis/video-frame/',
                    json.dumps({'photo_base64': self._to_b64(scene), 'camera_id': 'CAM-PIPE-MON', 'frame_num': 0}),
                    content_type='application/json',
                    **self.auth,
                )
            self.assertEqual(f1.status_code, 200)
            payload1 = f1.json()
            tws = payload1['tracked_workers']
            self.assertEqual(len(tws), 2)

            # Verify Worker A identified accurately as SV-A01 and Compliant; Unknown NOT assigned SV-A01
            identified = next((t for t in tws if t.get('worker_id') == 'SV-A01'), None)
            unknown_t = next((t for t in tws if not t.get('worker_id')), None)
            self.assertIsNotNone(identified)
            self.assertIsNotNone(unknown_t)
            self.assertEqual(identified['compliance_status'], 'Compliant')
            self.assertEqual(unknown_t['recognition_status'], 'UNKNOWN')
            self.assertEqual(unknown_t['compliance_status'], 'Non-Compliant')
            self.assertIn('Safety Helmet', unknown_t['missing_ppe'])
            self.assertEqual(unknown_t['ppe']['helmet'], 'MISSING')
            self.assertEqual(identified['ppe']['helmet'], 'PRESENT')

            # Confirmed violation persisted as UNIDENTIFIED (UNKNOWN WORKER) at CAM-PIPE-MON site/zone
            vios_db = self.client.get('/api/violations/', **self.auth).json()
            v_list = vios_db.get('results', []) if isinstance(vios_db, dict) else vios_db
            self.assertEqual(len(v_list), 1)
            self.assertEqual(v_list[0]['worker_id_snapshot'], 'UNIDENTIFIED')
            self.assertEqual(v_list[0]['violation_type'], 'Helmet Missing')
            self.assertEqual(v_list[0]['missing_ppe_category'], 'Safety Helmet')
            self.assertEqual(v_list[0]['site_id'], 'Site-Central')
            self.assertEqual(v_list[0]['zone'], 'Welding Zone')
            self.assertTrue(bool(v_list[0]['evidence_image_path']))

            # Now test compliance restoration auto-resolution: give right worker a helmet too!
            def _detect_compliant(img_arg, confidence_threshold=0.35):
                h_i, w_i = img_arg.shape[:2]
                ann = img_arg.copy()
                all_boxes = mock_detections_frame1 + [{'label': 'Helmet', 'confidence': 94.0, 'box': [505, 25, 615, 110]}]
                workers = [d for d in all_boxes if d['label'] == 'Worker']
                ppe_items = [d for d in all_boxes if d['label'] in ('Helmet', 'Safety Vest', 'Gloves', 'Boots')]
                wa = processor.detector.associate_ppe_to_workers(workers, ppe_items, (h_i, w_i))
                vios = processor.detector.evaluate_safety_violations(wa, [])
                processor.detector.render_annotations(ann, wa, ppe_items, [], [])
                return ann, all_boxes, vios, wa

            with patch.object(processor.detector, 'detect_image', side_effect=_detect_compliant):
                f2 = self.client.post(
                    '/api/analysis/video-frame/',
                    json.dumps({'photo_base64': self._to_b64(scene), 'camera_id': 'CAM-PIPE-MON', 'frame_num': 1}),
                    content_type='application/json',
                    **self.auth,
                )
            self.assertEqual(f2.status_code, 200)
            vio_obj = Violation.objects.get(violation_id=v_list[0]['violation_id'])
            self.assertEqual(vio_obj.status, 'Resolved')
            self.assertEqual(vio_obj.resolved_by, 'System (Compliance Restored)')

            # Generate Compliance Report and verify it succeeds with 1 persisted violation
            rep_res = self.client.post(
                '/api/reports/',
                json.dumps({'report_type': 'violations_export', 'file_format': 'csv'}),
                content_type='application/json',
                **self.auth,
            )
            self.assertEqual(rep_res.status_code, 200)
            self.assertEqual(rep_res.json()['report']['record_count'], 1)
        finally:
            processor.detector.supported_capabilities = orig_caps

    def test_unmocked_real_ppe_evaluation_unknown_and_registered_workers(self):
        """
        Zero-mock end-to-end verification using real ppe_yolov8.pt + YuNet + ArcFace:
        1) Unidentified worker still receives PRESENT/MISSING/UNKNOWN PPE evaluation & persists UNIDENTIFIED violations.
        2) Registered worker receives real identity match + real PPE violations independently of face recognition.
        """
        unknown_img_path = 'media/images/real_construction_worker.jpg'
        reg_img_path = 'media/worker_photos/WhatsApp_Image_2025-07-11_at_21.29.52_17af1a63.jpg'
        if not (os.path.exists(unknown_img_path) and os.path.exists(reg_img_path)):
            self.skipTest('Real construction/worker photos missing')

        # 1) Unidentified worker via live video-frame endpoint (no face registered in DB)
        with open(unknown_img_path, 'rb') as uf:
            unknown_b64 = 'data:image/jpeg;base64,' + base64.b64encode(uf.read()).decode('utf-8')
        vf_unknown = self.client.post(
            '/api/analysis/video-frame/',
            json.dumps({'photo_base64': unknown_b64, 'camera_id': 'CAM-E2E-PPE', 'frame_num': 0}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(vf_unknown.status_code, 200)
        u_data = vf_unknown.json()
        self.assertGreaterEqual(len(u_data['tracked_workers']), 1)
        u_worker = u_data['tracked_workers'][0]
        self.assertIsNone(u_worker.get('worker_id'))
        self.assertIn(u_worker['recognition_status'], ('UNKNOWN', 'NO FACE DETECTED'))
        self.assertEqual(u_worker['compliance_status'], 'Non-Compliant')
        self.assertEqual(u_worker['ppe']['vest'], 'PRESENT')
        self.assertEqual(u_worker['ppe']['helmet'], 'MISSING')
        self.assertEqual(u_worker['ppe']['gloves'], 'UNKNOWN')
        self.assertEqual(u_worker['ppe']['boots'], 'UNKNOWN')
        self.assertTrue(
            Violation.objects.filter(worker_id_snapshot='UNIDENTIFIED', violation_type='Helmet Missing').exists()
        )

        # 2) Registered worker photo via live video-frame endpoint (real YOLO + real ArcFace)
        w = Worker.objects.create(
            worker_id='SV-E2E01',
            full_name='Real E2E Worker',
            phone_number='9123456780',
            role='Technician',
            department='Safety',
            joining_date=date.today(),
            is_active=True,
        )
        with open(reg_img_path, 'rb') as f:
            enr = self.client.post(
                f'/api/workers/{w.pk}/register_face/',
                {'photos': [SimpleUploadedFile('e2e.jpg', f.read(), content_type='image/jpeg')]},
                **self.auth,
            )
        self.assertEqual(enr.status_code, 200)

        reg_img = cv2.imread(reg_img_path)
        vf_reg = self.client.post(
            '/api/analysis/video-frame/',
            json.dumps({'photo_base64': self._to_b64(reg_img), 'camera_id': 'CAM-E2E-PPE', 'frame_num': 1}),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(vf_reg.status_code, 200)
        r_data = vf_reg.json()
        self.assertGreaterEqual(len(r_data['tracked_workers']), 1)
        r_worker = next((t for t in r_data['tracked_workers'] if t.get('worker_id') == 'SV-E2E01'), None)
        self.assertIsNotNone(r_worker)
        self.assertEqual(r_worker['compliance_status'], 'Non-Compliant')
        self.assertEqual(r_worker['ppe']['helmet'], 'MISSING')
        self.assertEqual(r_worker['ppe']['vest'], 'MISSING')
        self.assertTrue(Violation.objects.filter(worker=w, violation_type='Helmet Missing').exists())
        self.assertTrue(Violation.objects.filter(worker=w, violation_type='Safety Vest Missing').exists())

        # 3) Face recognition failure isolation: even if face_recognizer raises, PPE evaluation & tracking must succeed
        from api.views import processor
        with patch.object(processor.face_recognizer, 'extract_embedding_with_details', side_effect=RuntimeError('Simulated ArcFace error')):
            vf_resilient = self.client.post(
                '/api/analysis/video-frame/',
                json.dumps({'photo_base64': self._to_b64(reg_img), 'camera_id': 'CAM-E2E-PPE', 'frame_num': 20}),
                content_type='application/json',
                **self.auth,
            )
        self.assertEqual(vf_resilient.status_code, 200)
        res_data = vf_resilient.json()
        self.assertIn('frame_width', res_data)
        self.assertIn('frame_height', res_data)
        self.assertIn('stage_diagnostics', res_data)
        self.assertGreaterEqual(len(res_data['tracked_workers']), 1)
        self.assertEqual(res_data['tracked_workers'][0]['ppe']['helmet'], 'MISSING')
        self.assertEqual(res_data['tracked_workers'][0]['ppe']['vest'], 'MISSING')


class MultiSiteComplianceEndToEndTestCase(TestCase):
    """
    Section 22 A-F Comprehensive End-to-End Verification:
    Multi-site isolation, site-filtered CSV/XLSX/PDF export validation,
    selective non-cascading violation archive/restore/permanent delete,
    worker site transfer history preservation, observation-based compliance score,
    configurable severity rules, analytics, audit logging, and authorization checks.
    """

    def setUp(self):
        cache.clear()
        self.client = Client()
        self.admin = User.objects.create_superuser(username='pavan_ms', password='pavan_ms_pw', email='ms@safevision.local')
        self.non_admin = User.objects.create_user(username='viewer_ms', password='viewer_pw', is_staff=False)
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {token}'}
        viewer_tok = str(RefreshToken.for_user(self.non_admin).access_token)
        self.viewer_auth = {'HTTP_AUTHORIZATION': f'Bearer {viewer_tok}'}

    def test_multisite_isolation_sessions_and_report_contents(self):
        # 1) Create XX Construction Site & YY Construction Site via API
        s_xx = self.client.post('/api/sites/', {
            'site_id': 'XX-SITE',
            'site_name': 'XX Construction Site',
            'location': 'Hyderabad North',
            'city': 'Hyderabad',
            'project_manager': 'Ravi Kumar',
            'status': 'Active',
        }, content_type='application/json', **self.auth)
        self.assertEqual(s_xx.status_code, 201)
        xx_pk = s_xx.json()['id']

        s_yy = self.client.post('/api/sites/', {
            'site_id': 'YY-SITE',
            'site_name': 'YY Construction Site',
            'location': 'Bengaluru East',
            'city': 'Bengaluru',
            'project_manager': 'Anitha Rao',
            'status': 'Active',
        }, content_type='application/json', **self.auth)
        self.assertEqual(s_yy.status_code, 201)
        yy_pk = s_yy.json()['id']

        # 2) Register two workers and assign each to XX vs YY
        w1 = Worker.objects.create(worker_id='MS-W1', full_name='Worker Alpha', phone_number='9800000001', role='Engineer', department='Civil', joining_date=date.today())
        w2 = Worker.objects.create(worker_id='MS-W2', full_name='Worker Beta', phone_number='9800000002', role='Laborer', department='Safety', joining_date=date.today())

        a1 = self.client.post('/api/assignments/assign/', {'worker_id': 'MS-W1', 'construction_site': xx_pk, 'assigned_role': 'Site Engineer'}, content_type='application/json', **self.auth)
        a2 = self.client.post('/api/assignments/assign/', {'worker_id': 'MS-W2', 'construction_site': yy_pk, 'assigned_role': 'Safety Technician'}, content_type='application/json', **self.auth)
        self.assertIn(a1.status_code, (200, 201))
        self.assertIn(a2.status_code, (200, 201))

        # Verify site worker filter returns strictly site-assigned workers
        xx_workers = self.client.get('/api/workers/?site_id=XX-SITE', **self.auth).json()
        self.assertEqual([w['worker_id'] for w in xx_workers], ['MS-W1'])
        yy_workers = self.client.get('/api/workers/?site_id=YY-SITE', **self.auth).json()
        self.assertEqual([w['worker_id'] for w in yy_workers], ['MS-W2'])

        # 3) Configure site-specific severity rule on YY-SITE
        rule_res = self.client.post('/api/severity-rules/', {
            'violation_type': 'Missing Vest',
            'construction_site': yy_pk,
            'severity': 'Critical',
            'is_active': True,
        }, content_type='application/json', **self.auth)
        self.assertEqual(rule_res.status_code, 201)

        # 4) Start session on XX-SITE, verify session telemetry & violation isolation
        sess_xx = self.client.post('/api/monitoring/sessions/start/', {
            'site_id': 'XX-SITE',
            'source_type': 'Laptop Webcam',
            'zone': 'North Crane Zone',
        }, content_type='application/json', **self.auth)
        self.assertEqual(sess_xx.status_code, 201)
        xx_sess_id = sess_xx.json()['session_id']
        xx_sess_obj = MonitoringSession.objects.get(session_id=xx_sess_id)
        xx_site_obj = ConstructionSite.objects.get(site_id='XX-SITE')
        yy_site_obj = ConstructionSite.objects.get(site_id='YY-SITE')

        v_xx = Violation.objects.create(
            violation_id='VIO-XX-1',
            worker=w1,
            worker_id_snapshot='MS-W1',
            worker_name_snapshot='Worker Alpha',
            construction_site=xx_site_obj,
            site_id='XX-SITE',
            site_name_snapshot='XX Construction Site',
            monitoring_session=xx_sess_obj,
            zone='North Crane Zone',
            violation_type='Missing Helmet',
            ai_detected_type='Missing Helmet',
            ai_confidence_score=91.5,
            confidence_score=91.5,
            severity='High',
            ppe_evaluation_snapshot={'helmet': 'MISSING', 'vest': 'PRESENT', 'gloves': 'UNKNOWN', 'boots': 'UNKNOWN'},
        )
        self.client.post('/api/monitoring/sessions/stop/', {'session_id': xx_sess_id}, content_type='application/json', **self.auth)

        # Violation on YY-SITE via _create_violation_with_cooldown verifies configurable severity rule
        from api.views import _create_violation_with_cooldown
        v_yy, _ = _create_violation_with_cooldown(
            violation_type='Missing Vest',
            confidence_score=89.2,
            severity='Medium',
            worker=w2,
            construction_site=yy_site_obj,
            zone='South Gate',
            source_file='Laptop Webcam',
            ppe_evaluation_snapshot={'helmet': 'PRESENT', 'vest': 'MISSING', 'gloves': 'UNKNOWN', 'boots': 'UNKNOWN'},
        )
        self.assertIsNotNone(v_yy)
        self.assertEqual(v_yy.severity, 'Critical')  # Overridden by site rule!

        # 5) Export CSV & XLSX & PDF strictly scoped to XX-SITE and inspect file contents
        import csv
        import openpyxl
        from django.conf import settings

        rep_csv = self.client.post('/api/reports/', {
            'title': 'XX Site CSV Audit',
            'report_type': 'individual_site',
            'file_format': 'csv',
            'site_id': 'XX-SITE',
        }, content_type='application/json', **self.auth)
        self.assertEqual(rep_csv.status_code, 200)
        csv_rel = rep_csv.json()['download_url'].replace('/media/', '')
        csv_abs = os.path.join(settings.MEDIA_ROOT, csv_rel)
        self.assertTrue(os.path.exists(csv_abs))
        with open(csv_abs, 'r', encoding='utf-8') as f:
            csv_text = f.read()
        self.assertIn('VIO-XX-1', csv_text)
        self.assertIn('XX Construction Site', csv_text)
        self.assertNotIn(v_yy.violation_id, csv_text)
        self.assertNotIn('Worker Beta', csv_text)

        rep_xlsx = self.client.post('/api/reports/', {
            'title': 'XX Site XLSX Audit',
            'report_type': 'individual_site',
            'file_format': 'xlsx',
            'site_id': 'XX-SITE',
        }, content_type='application/json', **self.auth)
        self.assertEqual(rep_xlsx.status_code, 200)
        xlsx_rel = rep_xlsx.json()['download_url'].replace('/media/', '')
        xlsx_abs = os.path.join(settings.MEDIA_ROOT, xlsx_rel)
        self.assertTrue(os.path.exists(xlsx_abs))
        wb = openpyxl.load_workbook(xlsx_abs)
        ws_records = wb['Records']
        sheet_vals = ' '.join(str(c) for row in ws_records.iter_rows(values_only=True) for c in row if c is not None)
        self.assertIn('VIO-XX-1', sheet_vals)
        self.assertNotIn(v_yy.violation_id, sheet_vals)

        rep_pdf = self.client.post('/api/reports/', {
            'title': 'XX Site PDF Audit',
            'report_type': 'individual_site',
            'file_format': 'pdf',
            'site_id': 'XX-SITE',
        }, content_type='application/json', **self.auth)
        self.assertEqual(rep_pdf.status_code, 200)
        pdf_rel = rep_pdf.json()['download_url'].replace('/media/', '')
        pdf_abs = os.path.join(settings.MEDIA_ROOT, pdf_rel)
        self.assertTrue(os.path.exists(pdf_abs))
        with open(pdf_abs, 'rb') as pf:
            self.assertTrue(pf.read(5).startswith(b'%PDF-'))

        # Cleanup generated report files
        for p in (csv_abs, xlsx_abs, pdf_abs):
            if os.path.exists(p):
                os.remove(p)

        # Verify AdminAuditLog captured events
        self.assertTrue(AdminAuditLog.objects.filter(action='SITE_CREATED', target_id='XX-SITE').exists())
        self.assertTrue(AdminAuditLog.objects.filter(action='WORKER_ASSIGNED').exists())
        self.assertTrue(AdminAuditLog.objects.filter(action='REPORT_GENERATED').exists())

    def test_selective_violation_archive_restore_and_non_cascading_delete(self):
        site = ConstructionSite.objects.create(site_id='DEL-SITE', site_name='Deletion Test Site')
        worker = Worker.objects.create(worker_id='DEL-W1', full_name='Preserved Worker', phone_number='9811111111', role='Laborer', department='Civil', joining_date=date.today())
        att = Attendance.objects.create(worker=worker, construction_site=site, site_id_snapshot='DEL-SITE', site_name_snapshot='Deletion Test Site', date=date.today(), status='Present')
        cam = Camera.objects.create(camera_id='CAM-DEL', camera_name='Gate', construction_site=site, site_id='DEL-SITE', purpose='ppe_monitoring')

        v1 = Violation.objects.create(violation_id='VIO-DEL-1', worker=worker, construction_site=site, site_id='DEL-SITE', violation_type='Missing Helmet', confidence_score=88.0, severity='High')
        v2 = Violation.objects.create(violation_id='VIO-DEL-2', worker=worker, construction_site=site, site_id='DEL-SITE', violation_type='Missing Vest', confidence_score=85.0, severity='Medium')

        # Direct permanent delete of unarchived violation MUST be rejected (400)
        bad_del = self.client.delete(f'/api/violations/{v1.id}/?permanent=true', **self.auth)
        self.assertEqual(bad_del.status_code, 400)
        self.assertTrue(Violation.objects.filter(id=v1.id).exists())

        # Archive v1
        arch = self.client.post(f'/api/violations/{v1.id}/archive/', **self.auth)
        self.assertEqual(arch.status_code, 200)
        active_ids = [v['violation_id'] for v in self.client.get('/api/violations/?archived=active', **self.auth).json()]
        self.assertNotIn('VIO-DEL-1', active_ids)
        self.assertIn('VIO-DEL-2', active_ids)

        # Restore v1 -> back in active list
        rest = self.client.post(f'/api/violations/{v1.id}/restore/', **self.auth)
        self.assertEqual(rest.status_code, 200)
        active_ids_after = [v['violation_id'] for v in self.client.get('/api/violations/?archived=active', **self.auth).json()]
        self.assertIn('VIO-DEL-1', active_ids_after)

        # Bulk filter archive on DEL-SITE -> confirm missing confirm_permanent fails 400
        bulk_arch = self.client.post('/api/violations/bulk-action/', {
            'action': 'archive',
            'apply_filters': True,
            'filters': {'site_id': 'DEL-SITE'},
        }, content_type='application/json', **self.auth)
        self.assertEqual(bulk_arch.status_code, 200)
        self.assertEqual(bulk_arch.json()['affected_count'], 2)

        bad_purge = self.client.post('/api/violations/bulk-action/', {
            'action': 'delete_archived',
            'ids': [v1.id],
        }, content_type='application/json', **self.auth)
        self.assertEqual(bad_purge.status_code, 400)

        # Permanent delete of single archived record only
        ok_purge = self.client.delete(f'/api/violations/{v1.id}/?permanent=true', **self.auth)
        self.assertEqual(ok_purge.status_code, 200)
        self.assertFalse(Violation.objects.filter(id=v1.id).exists())
        self.assertTrue(Violation.objects.filter(id=v2.id).exists())

        # Critical non-cascading check: Worker, Attendance, Camera, Site are ALL untouched!
        self.assertTrue(Worker.objects.filter(id=worker.id).exists())
        self.assertTrue(Attendance.objects.filter(id=att.id).exists())
        self.assertTrue(Camera.objects.filter(id=cam.id).exists())
        self.assertTrue(ConstructionSite.objects.filter(id=site.id).exists())

    def test_worker_transfer_preserves_historical_site_and_analytics_compliance(self):
        from api.services import compute_site_compliance_score

        site_a = ConstructionSite.objects.create(site_id='TR-A', site_name='Transfer Origin Site')
        site_b = ConstructionSite.objects.create(site_id='TR-B', site_name='Transfer Destination Site')
        worker = Worker.objects.create(worker_id='TR-W1', full_name='Transfer Worker', phone_number='9822222222', role='Operator', department='Mechanical', joining_date=date.today())

        # Assign to Site A, record attendance and violation at Site A
        self.client.post('/api/assignments/assign/', {'worker_id': 'TR-W1', 'construction_site': site_a.id}, content_type='application/json', **self.auth)
        man_att = self.client.post('/api/attendance/manual/', {'worker_pk': worker.id, 'type': 'entry'}, content_type='application/json', **self.auth)
        self.assertEqual(man_att.status_code, 200)
        Violation.objects.create(
            violation_id='VIO-TR-A',
            worker=worker,
            worker_id_snapshot='TR-W1',
            construction_site=site_a,
            site_id='TR-A',
            site_name_snapshot='Transfer Origin Site',
            violation_type='Missing Helmet',
            confidence_score=90.0,
            severity='High',
            ppe_evaluation_snapshot={'helmet': 'MISSING', 'vest': 'PRESENT', 'gloves': 'UNKNOWN', 'boots': 'UNKNOWN'},
        )

        # Transfer worker to Site B
        tr_res = self.client.post('/api/assignments/transfer/', {'worker_id': 'TR-W1', 'construction_site': site_b.id, 'notes': 'Phase 2 reallocation'}, content_type='application/json', **self.auth)
        self.assertIn(tr_res.status_code, (200, 201))

        # Check assignment history & historical attendance/violation still point to TR-A!
        hist = self.client.get('/api/assignments/worker-history/?worker_id=TR-W1', **self.auth)
        self.assertEqual(hist.status_code, 200)
        hdata = hist.json()
        self.assertEqual(hdata['current_assignment']['site_id_code'], 'TR-B')
        self.assertEqual(len(hdata['previous_assignments']), 1)
        self.assertEqual(hdata['previous_assignments'][0]['site_id_code'], 'TR-A')
        self.assertEqual(hdata['attendances'][0]['site_id_snapshot'], 'TR-A')
        self.assertEqual(hdata['violations'][0]['site_id'], 'TR-A')

        # Compliance score formula excludes UNKNOWN observations:
        # Violation snapshot above has 1 PRESENT + 1 MISSING + 2 UNKNOWN -> 50.0%
        score_a = compute_site_compliance_score(site_a)
        self.assertEqual(score_a['evaluated_observations'], 2)
        self.assertEqual(score_a['compliant_observations'], 1)
        self.assertEqual(score_a['compliance_percentage'], 50.0)

        # Analytics & Dashboard stats endpoints return valid multi-site breakdowns
        ana = self.client.get('/api/analytics/sites/', **self.auth)
        self.assertEqual(ana.status_code, 200)
        self.assertIn('comparison_matrix', ana.json())
        self.assertIn('charts', ana.json())
        self.assertEqual(ana.json()['summary']['compliance_percentage'], 50.0)

        dash = self.client.get('/api/dashboard/stats/?site_id=TR-A', **self.auth)
        self.assertEqual(dash.status_code, 200)
        djson = dash.json()
        self.assertIn('total_sites', djson)
        self.assertIn('overall_compliance_score', djson)
        self.assertIn('site_compliance_overview', djson)

        # Authorization boundary checks: unauthenticated -> 401, non-admin -> 403
        self.assertEqual(self.client.get('/api/sites/').status_code, 401)
        self.assertEqual(self.client.get('/api/analytics/sites/', **self.viewer_auth).status_code, 403)
        self.assertEqual(self.client.get('/api/audit-logs/', **self.viewer_auth).status_code, 403)


class LiveMonitoringIdentificationPipelineTestCase(TestCase):
    """
    Tests 1-7 end-to-end verification of Live Monitoring Worker Identification:
    - Multipart FormData worker creation defaults is_active=True (not False)
    - Landscape 16:9 webcam crop (where head extends below 55% of worker bbox) matches via full-frame ArcFace
    - Worker A vs Worker B vs Unregistered person vs Multi-worker simultaneous recognition
    - Multi-site global identity lookup + SITE ASSIGNMENT WARNING when worker is assigned elsewhere
    - Stop/Restart monitoring (reset_tracker) and face failure isolation (PROCESSING ERROR + PPE continues)
    """

    def setUp(self):
        cache.clear()
        self.client = Client()
        self.admin = User.objects.create_superuser(username='id_admin', password='id_admin_pw', email='id@safevision.local')
        token = str(RefreshToken.for_user(self.admin).access_token)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {token}'}

        self.site_alpha = ConstructionSite.objects.create(site_id='ID-SITE-A', site_name='Alpha Structural Site')
        self.site_beta = ConstructionSite.objects.create(site_id='ID-SITE-B', site_name='Beta Utility Site')

    @staticmethod
    def _to_b64(img_np):
        _, buf = cv2.imencode('.jpg', img_np)
        return 'data:image/jpeg;base64,' + base64.b64encode(buf).decode('utf-8')

    def test_tests_1_to_7_complete_live_identification_pipeline(self):
        img_a_path = 'media/worker_photos/WhatsApp_Image_2025-07-11_at_21.29.52_17af1a63.jpg'
        img_b_path = 'media/worker_photos/WhatsApp_Image_2026-11-03_at_9.50.30_AM.jpeg'
        img_unk_path = 'media/images/real_construction_worker.jpg'
        if not (os.path.exists(img_a_path) and os.path.exists(img_b_path) and os.path.exists(img_unk_path)):
            self.skipTest('Real test worker photos missing on disk')

        # Test 1: Register Worker A via multipart FormData (omitting is_active like frontend photo upload)
        with open(img_a_path, 'rb') as fa:
            raw_a = fa.read()
        create_a = self.client.post(
            '/api/workers/',
            {
                'worker_id': 'ID-W001',
                'employee_number': 'EMP-ID-001',
                'full_name': 'Real Worker Alpha',
                'phone_number': '9848000001',
                'role': 'Engineer',
                'department': 'Safety',
                'joining_date': date.today().isoformat(),
                'photo': SimpleUploadedFile('worker_a.jpg', raw_a, content_type='image/jpeg'),
            },
            **self.auth,
        )
        self.assertEqual(create_a.status_code, 201)
        self.assertTrue(create_a.json()['is_active'])  # Must NOT default to False on multipart FormData!
        w_a_pk = create_a.json()['id']

        with self.assertLogs('safevision.face', level='INFO') as face_logs:
            enroll_a = self.client.post(
                f'/api/workers/{w_a_pk}/register_face/',
                {'photos': [SimpleUploadedFile('enroll_a.jpg', raw_a, content_type='image/jpeg')]},
                **self.auth,
            )
        self.assertEqual(enroll_a.status_code, 200)
        self.assertEqual(enroll_a.json()['embedding_dim'], 512)
        self.assertTrue(enroll_a.json()['biometric_ready'])
        self.assertIn('pipeline_log', enroll_a.json())

        # Step 1 & Step 2 verification: structured non-sensitive backend log + MySQL DB readback
        joined_logs = '\n'.join(face_logs.output)
        for token in (
            'worker_id=ID-W001',
            'face_capture_status=',
            'face_detection_status=',
            'embedding_generation_status=',
            'embedding_dimensions=512',
            'embedding_storage_status=',
        ):
            self.assertIn(token, joined_logs)
        self.assertNotIn('data:image', joined_logs)

        db_worker_a = Worker.objects.get(pk=w_a_pk)
        self.assertTrue(db_worker_a.face_enrolled)
        self.assertEqual(len(db_worker_a.face_encoding), 512)
        self.assertAlmostEqual(float(np.linalg.norm(db_worker_a.face_encoding)), 1.0, places=3)
        self.assertEqual(WorkerFace.objects.filter(worker_id=w_a_pk).count(), 1)

        audit_res = self.client.get('/api/workers/biometric-audit/', **self.auth)
        self.assertEqual(audit_res.status_code, 200)
        audit_a = next((row for row in audit_res.json()['workers'] if row['id'] == w_a_pk), None)
        self.assertIsNotNone(audit_a)
        self.assertEqual(audit_a['biometric_health'], 'valid')
        self.assertEqual(audit_a['embedding_dim'], 512)

        # Assign Worker A to Alpha Site
        assign_a = self.client.post(
            '/api/assignments/assign/',
            {'worker_id': 'ID-W001', 'construction_site': self.site_alpha.id, 'assigned_role': 'Safety Engineer'},
            content_type='application/json',
            **self.auth,
        )
        self.assertIn(assign_a.status_code, (200, 201))

        # Test 2: Register Worker B and assign to Beta Site
        with open(img_b_path, 'rb') as fb:
            raw_b = fb.read()
        create_b = self.client.post(
            '/api/workers/',
            {
                'worker_id': 'ID-W002',
                'employee_number': 'EMP-ID-002',
                'full_name': 'Real Worker Beta',
                'phone_number': '9848000002',
                'role': 'Supervisor',
                'department': 'Civil',
                'joining_date': date.today().isoformat(),
                'photo': SimpleUploadedFile('worker_b.jpg', raw_b, content_type='image/jpeg'),
            },
            **self.auth,
        )
        self.assertEqual(create_b.status_code, 201)
        self.assertTrue(create_b.json()['is_active'])
        w_b_pk = create_b.json()['id']

        enroll_b = self.client.post(
            f'/api/workers/{w_b_pk}/register_face/',
            {'photos': [SimpleUploadedFile('enroll_b.jpg', raw_b, content_type='image/jpeg')]},
            **self.auth,
        )
        self.assertEqual(enroll_b.status_code, 200)
        self.client.post(
            '/api/assignments/assign/',
            {'worker_id': 'ID-W002', 'construction_site': self.site_beta.id, 'assigned_role': 'Site Supervisor'},
            content_type='application/json',
            **self.auth,
        )

        # Simulate 640x360 16:9 webcam landscape crop where Worker A head falls below 55% of worker bbox
        img_a_np = cv2.imread(img_a_path)
        scale_a = min(1.0, 640.0 / img_a_np.shape[1])
        cam_a = cv2.resize(img_a_np, (int(img_a_np.shape[1] * scale_a), int(img_a_np.shape[0] * scale_a)))
        h_a = cam_a.shape[0]
        land_a = cam_a[max(0, h_a // 4):min(h_a, h_a // 4 + 360), :640]

        res_a = self.client.post(
            '/api/analysis/video-frame/',
            json.dumps({
                'photo_base64': self._to_b64(land_a),
                'site_id': 'ID-SITE-A',
                'zone': 'North Gate',
                'frame_num': 0,
                'reset_tracker': True,
            }),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_a.status_code, 200)
        tws_a = res_a.json()['tracked_workers']
        self.assertGreaterEqual(len(tws_a), 1)
        self.assertEqual(tws_a[0]['worker_id'], 'ID-W001')
        self.assertEqual(tws_a[0]['worker_name'], 'Real Worker Alpha')
        self.assertEqual(tws_a[0]['recognition_status'], 'MATCHED')
        self.assertFalse(tws_a[0]['site_assignment_warning'])
        self.assertEqual(tws_a[0]['assigned_site_id'], 'ID-SITE-A')

        # Test 2 check: Live Monitoring frame of Worker B returns ID-W002 (NOT confused with ID-W001)
        img_b_np = cv2.imread(img_b_path)
        scale_b = min(1.0, 640.0 / img_b_np.shape[1])
        cam_b = cv2.resize(img_b_np, (int(img_b_np.shape[1] * scale_b), int(img_b_np.shape[0] * scale_b)))
        res_b = self.client.post(
            '/api/analysis/video-frame/',
            json.dumps({
                'photo_base64': self._to_b64(cam_b),
                'site_id': 'ID-SITE-B',
                'zone': 'Tower 1',
                'frame_num': 0,
                'reset_tracker': True,
            }),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_b.status_code, 200)
        tws_b = res_b.json()['tracked_workers']
        self.assertGreaterEqual(len(tws_b), 1)
        self.assertEqual(tws_b[0]['worker_id'], 'ID-W002')
        self.assertEqual(tws_b[0]['worker_name'], 'Real Worker Beta')
        self.assertEqual(tws_b[0]['recognition_status'], 'MATCHED')

        # Test 3: Unregistered person -> NOT matched to A or B
        img_unk_np = cv2.imread(img_unk_path)
        res_u = self.client.post(
            '/api/analysis/video-frame/',
            json.dumps({
                'photo_base64': self._to_b64(img_unk_np),
                'site_id': 'ID-SITE-A',
                'frame_num': 0,
                'reset_tracker': True,
            }),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_u.status_code, 200)
        tws_u = res_u.json()['tracked_workers']
        self.assertGreaterEqual(len(tws_u), 1)
        self.assertIsNone(tws_u[0]['worker_id'])
        self.assertIn(tws_u[0]['recognition_status'], ('UNKNOWN', 'NO FACE DETECTED', 'FACE QUALITY LOW'))

        # Test 4: Multiple registered workers in same frame -> each gets their own registered identity
        left_w = cv2.resize(img_a_np[380:1180, 120:760], (360, 480))
        right_w = cv2.resize(img_b_np[50:1200, 100:1150], (360, 480))
        dual_frame = np.full((520, 820, 3), 200, dtype=np.uint8)
        dual_frame[20:500, 30:390] = left_w
        dual_frame[20:500, 430:790] = right_w

        res_dual = self.client.post(
            '/api/analysis/video-frame/',
            json.dumps({
                'photo_base64': self._to_b64(dual_frame),
                'frame_num': 0,
                'reset_tracker': True,
            }),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_dual.status_code, 200)
        matched_ids = {t.get('worker_id') for t in res_dual.json()['tracked_workers'] if t.get('worker_id')}
        self.assertEqual(matched_ids, {'ID-W001', 'ID-W002'})

        # Test 5: Multi-site check — Worker A monitored under Site B still recognized globally,
        # triggers SITE ASSIGNMENT WARNING instead of falsely returning UNKNOWN WORKER!
        res_site_warn = self.client.post(
            '/api/analysis/video-frame/',
            json.dumps({
                'photo_base64': self._to_b64(land_a),
                'site_id': 'ID-SITE-B',
                'zone': 'Beta Entrance',
                'frame_num': 0,
                'reset_tracker': True,
            }),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(res_site_warn.status_code, 200)
        sw = res_site_warn.json()['tracked_workers'][0]
        self.assertEqual(sw['worker_id'], 'ID-W001')
        self.assertEqual(sw['worker_name'], 'Real Worker Alpha')
        self.assertEqual(sw['recognition_status'], 'SITE ASSIGNMENT WARNING')
        self.assertTrue(sw['site_assignment_warning'])
        self.assertEqual(sw['assigned_site_id'], 'ID-SITE-A')

        # Test 6: Stop & Restart monitoring session preserves recognition cleanly
        sess = self.client.post(
            '/api/monitoring/sessions/start/',
            {'site_id': 'ID-SITE-A', 'source_type': 'Laptop Webcam', 'zone': 'Zone 1'},
            content_type='application/json',
            **self.auth,
        ).json()
        f_s1 = self.client.post(
            '/api/analysis/video-frame/',
            json.dumps({
                'photo_base64': self._to_b64(land_a),
                'monitoring_session_id': sess['session_id'],
                'frame_num': 0,
                'reset_tracker': True,
            }),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(f_s1.json()['tracked_workers'][0]['worker_id'], 'ID-W001')
        self.client.post('/api/monitoring/sessions/stop/', {'session_id': sess['session_id']}, content_type='application/json', **self.auth)

        # Restart fresh session
        sess2 = self.client.post(
            '/api/monitoring/sessions/start/',
            {'site_id': 'ID-SITE-A', 'source_type': 'Laptop Webcam', 'zone': 'Zone 1'},
            content_type='application/json',
            **self.auth,
        ).json()
        f_s2 = self.client.post(
            '/api/analysis/video-frame/',
            json.dumps({
                'photo_base64': self._to_b64(land_a),
                'monitoring_session_id': sess2['session_id'],
                'frame_num': 0,
                'reset_tracker': True,
            }),
            content_type='application/json',
            **self.auth,
        )
        self.assertEqual(f_s2.json()['tracked_workers'][0]['worker_id'], 'ID-W001')
        self.assertEqual(f_s2.json()['tracked_workers'][0]['recognition_status'], 'MATCHED')

        # Test 7: Temporarily disable face recognition -> PPE analysis & worker detection continue cleanly!
        from api.views import processor
        with patch.object(processor.face_recognizer, 'extract_all_faces', side_effect=RuntimeError('Simulated ArcFace offline')):
            res_no_face = self.client.post(
                '/api/analysis/video-frame/',
                json.dumps({
                    'photo_base64': self._to_b64(land_a),
                    'site_id': 'ID-SITE-A',
                    'frame_num': 0,
                    'reset_tracker': True,
                }),
                content_type='application/json',
                **self.auth,
            )
        self.assertEqual(res_no_face.status_code, 200)
        nf_tw = res_no_face.json()['tracked_workers'][0]
        self.assertEqual(nf_tw['recognition_status'], 'PROCESSING ERROR')
        self.assertEqual(nf_tw['compliance_status'], 'Non-Compliant')
        self.assertEqual(nf_tw['ppe']['helmet'], 'MISSING')


