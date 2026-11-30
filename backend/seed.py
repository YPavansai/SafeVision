import os
import django
import csv
import cv2
import numpy as np
from datetime import date, datetime, timedelta
from django.conf import settings
from django.utils import timezone

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'safevision.settings')
django.setup()

from django.contrib.auth.models import User
from api.models import (
    Camera, Worker, WorkerFace, Attendance, Shift,
    Violation, Notification, AISystemConfig, MediaFile, SystemReport
)
from api.cv.face_recognizer import ArcFaceRecognizer

face_engine = ArcFaceRecognizer()


def seed():
    # 1. Default Admin User (Username: pavan, Password from env or 'pavan' in dev)
    admin_user, _ = User.objects.get_or_create(username='pavan')
    admin_password = os.environ.get('DEFAULT_ADMIN_PASSWORD', 'pavan')
    admin_user.set_password(admin_password)
    admin_user.email = 'pavan@safevision.local'
    admin_user.first_name = 'Pavan'
    admin_user.last_name = 'Sai'
    admin_user.is_staff = True
    admin_user.is_superuser = True
    admin_user.save()
    print("[Seed] Configured default Admin user (username: pavan)")

    # 2. AI Config
    AISystemConfig.objects.get_or_create(
        id=1,
        defaults={
            'processing_fps': 10,
            'confidence_threshold': 0.50,
            'frame_skip': 2,
            'face_recognition_threshold': 76.0,
            'violation_cooldown_seconds': 60,
            'attendance_cooldown_seconds': 60,
        }
    )

    # 3. Registered Cameras & Locations
    cameras_data = [
        {
            'camera_id': 'CAM-01',
            'camera_name': 'North Gate Entry Kiosk',
            'site_id': 'Construction Site A',
            'building': 'Main Building',
            'floor': 'Ground Floor',
            'zone': 'Zone 1 - Main Gate',
            'monitoring_area': 'Worker Biometric Entry Turnstile',
            'purpose': 'entry',
            'status': 'Active',
        },
        {
            'camera_id': 'CAM-02',
            'camera_name': 'North Gate Exit Kiosk',
            'site_id': 'Construction Site A',
            'building': 'Main Building',
            'floor': 'Ground Floor',
            'zone': 'Zone 1 - Main Gate',
            'monitoring_area': 'Worker Biometric Exit Turnstile',
            'purpose': 'exit',
            'status': 'Active',
        },
        {
            'camera_id': 'CAM-03',
            'camera_name': 'Scaffolding Sector Dome',
            'site_id': 'Construction Site A',
            'building': 'Main Building',
            'floor': 'Ground Floor',
            'zone': 'Zone 2',
            'monitoring_area': 'Structural Assembly Bay',
            'purpose': 'ppe_monitoring',
            'status': 'Active',
        },
        {
            'camera_id': 'CAM-04',
            'camera_name': 'Crane & Heavy Rigging Cam',
            'site_id': 'Construction Site B',
            'building': 'Tower Annex',
            'floor': 'Level 2',
            'zone': 'Zone 3',
            'monitoring_area': 'Heavy Machinery Perimeter',
            'purpose': 'ppe_monitoring',
            'status': 'Active',
        },
    ]
    cameras = {}
    for cdata in cameras_data:
        cam, _ = Camera.objects.update_or_create(camera_id=cdata['camera_id'], defaults=cdata)
        cameras[cam.camera_id] = cam
    print(f"[Seed] Seeded {len(cameras)} monitoring cameras & site locations.")

    # 4. Extended Workers Roster
    workers_data = [
        {'worker_id': 'W-001', 'employee_number': 'EMP-1001', 'full_name': 'Pavan Sai', 'phone_number': '+91 98765 43210', 'role': 'Engineer', 'department': 'Safety', 'joining_date': date(2025, 1, 15), 'safety_score': 95},
        {'worker_id': 'W-002', 'employee_number': 'EMP-1002', 'full_name': 'Rajesh Kumar', 'phone_number': '+91 98123 45678', 'role': 'Supervisor', 'department': 'Civil', 'joining_date': date(2025, 2, 1), 'safety_score': 88},
        {'worker_id': 'W-003', 'employee_number': 'EMP-1003', 'full_name': 'Vikram Singh', 'phone_number': '+91 97654 32109', 'role': 'Operator', 'department': 'Mechanical', 'joining_date': date(2025, 3, 10), 'safety_score': 92},
        {'worker_id': 'W-004', 'employee_number': 'EMP-1004', 'full_name': 'Priya Sharma', 'phone_number': '+91 99887 76655', 'role': 'Electrician', 'department': 'Electrical', 'joining_date': date(2025, 4, 5), 'safety_score': 100},
        {'worker_id': 'W-005', 'employee_number': 'EMP-1005', 'full_name': 'Amit Patel', 'phone_number': '+91 98712 34567', 'role': 'Laborer', 'department': 'Civil', 'joining_date': date(2025, 5, 12), 'safety_score': 78},
        {'worker_id': 'W-006', 'employee_number': 'EMP-1006', 'full_name': 'Suresh Reddy', 'phone_number': '+91 91234 56789', 'role': 'Laborer', 'department': 'Mechanical', 'joining_date': date(2025, 6, 1), 'safety_score': 85},
        {'worker_id': 'W-007', 'employee_number': 'EMP-1007', 'full_name': 'Sunita Verma', 'phone_number': '+91 92345 67890', 'role': 'Engineer', 'department': 'Safety', 'joining_date': date(2025, 6, 15), 'safety_score': 98},
        {'worker_id': 'W-008', 'employee_number': 'EMP-1008', 'full_name': 'Rahul Gupta', 'phone_number': '+91 93456 78901', 'role': 'Operator', 'department': 'Civil', 'joining_date': date(2025, 7, 1), 'safety_score': 90},
    ]

    workers = []
    for wdata in workers_data:
        worker, _ = Worker.objects.update_or_create(
            worker_id=wdata['worker_id'],
            defaults=wdata,
        )
        # Generate distinct structured facial signature if not enrolled yet
        if not worker.face_encoding:
            dummy_face = np.zeros((160, 160, 3), dtype=np.uint8)
            idx = int(wdata['worker_id'].split('-')[1])
            dummy_face[:, :] = (160, 175, 190)
            cv2.circle(dummy_face, (80, 75), 42 - (idx % 6), (110, 125, 145), -1)
            cv2.circle(dummy_face, (62 + (idx % 5), 65), 7, (25, 25, 25), -1)
            cv2.circle(dummy_face, (98 - (idx % 5), 65), 7, (25, 25, 25), -1)
            cv2.line(dummy_face, (80, 75), (80, 95 + (idx % 4)), (40, 40, 40), 3)
            cv2.ellipse(dummy_face, (80, 112 + (idx % 4)), (18 + (idx % 5), 7), 0, 0, 180, (30, 30, 110), -1)

            details = face_engine.extract_embedding_with_details(dummy_face, allow_fallback=True)
            if details:
                worker.face_encoding = details['embedding']
                worker.face_enrolled = True
                worker.save(update_fields=['face_encoding', 'face_enrolled'])
                WorkerFace.objects.get_or_create(
                    worker=worker,
                    angle_label='Seed-Frontal',
                    defaults={
                        'embedding_vector': details['embedding'],
                        'embedding_hash': details['embedding_hash'],
                        'quality_score': details['quality']['quality_score'],
                        'lighting_status': details['quality']['lighting_status'],
                        'is_aligned': details['is_aligned'],
                    }
                )
        workers.append(worker)
        print(f"[Seed] Processed worker {worker.full_name} ({worker.worker_id})")

    # 5. Multi-Day Attendance Records
    today = timezone.localdate()
    for d_offset in range(5):
        current_date = today - timedelta(days=d_offset)
        for i, w in enumerate(workers):
            if (i + d_offset) % 5 == 0:
                continue
            entry_t = timezone.make_aware(datetime.combine(current_date, datetime.min.time()) + timedelta(hours=8, minutes=(i * 12) % 45))
            exit_t = entry_t + timedelta(hours=8, minutes=15)
            status_val = 'Completed' if d_offset > 0 else ('Present' if i < 4 else 'Completed')

            Attendance.objects.get_or_create(
                worker=w,
                date=current_date,
                defaults={
                    'worker_name_snapshot': w.full_name,
                    'employee_number_snapshot': w.employee_number or w.worker_id,
                    'entry_time': entry_t,
                    'exit_time': exit_t if status_val == 'Completed' else None,
                    'total_hours': 8.25 if status_val == 'Completed' else 0.0,
                    'status': status_val,
                    'entry_camera': cameras['CAM-01'],
                    'entry_camera_id_snapshot': 'CAM-01',
                    'exit_camera': cameras['CAM-02'] if status_val == 'Completed' else None,
                    'exit_camera_id_snapshot': 'CAM-02' if status_val == 'Completed' else '',
                    'entry_confidence': 93.5,
                    'exit_confidence': 92.8 if status_val == 'Completed' else None,
                }
            )
    print("[Seed] Seeded multi-day attendance records across workers.")

    # 6. Safety Violation Records with Camera Location Snapshots
    violations_data = [
        {'violation_id': 'ALT-1001', 'worker': workers[4], 'violation_type': 'Helmet Missing', 'severity': 'High', 'camera': cameras['CAM-03'], 'source_file': 'construction_1.mp4', 'status': 'Pending', 'review_status': 'Pending Review', 'confidence_score': 96.5},
        {'violation_id': 'ALT-1002', 'worker': workers[5], 'violation_type': 'Safety Vest Missing', 'severity': 'Medium', 'camera': cameras['CAM-03'], 'source_file': 'helmet_violation.mp4', 'status': 'Resolved', 'review_status': 'Resolved', 'confidence_score': 91.2, 'resolved_by': 'pavan'},
        {'violation_id': 'ALT-1003', 'worker': None, 'violation_type': 'Fire Hazard', 'severity': 'Critical', 'camera': cameras['CAM-04'], 'source_file': 'fire_alert.mp4', 'status': 'Pending', 'review_status': 'Confirmed', 'confidence_score': 99.1},
        {'violation_id': 'ALT-1004', 'worker': workers[2], 'violation_type': 'Gloves Missing', 'severity': 'Low', 'camera': cameras['CAM-04'], 'source_file': 'construction_2.mp4', 'status': 'Resolved', 'review_status': 'Resolved', 'confidence_score': 88.4, 'resolved_by': 'pavan'},
        {'violation_id': 'ALT-1005', 'worker': workers[1], 'violation_type': 'Boots Missing', 'severity': 'Low', 'camera': cameras['CAM-03'], 'source_file': 'construction_1.mp4', 'status': 'Resolved', 'review_status': 'Resolved', 'confidence_score': 89.0, 'resolved_by': 'pavan'},
        {'violation_id': 'ALT-1006', 'worker': workers[7], 'violation_type': 'Restricted Area', 'severity': 'High', 'camera': cameras['CAM-01'], 'source_file': 'CAM-01', 'status': 'Pending', 'review_status': 'Pending Review', 'confidence_score': 94.8},
        {'violation_id': 'ALT-1007', 'worker': None, 'violation_type': 'Unrecognized Intruder', 'severity': 'High', 'camera': cameras['CAM-01'], 'source_file': 'CAM-01', 'status': 'Pending', 'review_status': 'Pending Review', 'confidence_score': 34.2},
        {'violation_id': 'ALT-1008', 'worker': workers[5], 'violation_type': 'Helmet Missing', 'severity': 'High', 'camera': cameras['CAM-04'], 'source_file': 'construction_2.mp4', 'status': 'Pending', 'review_status': 'Pending Review', 'confidence_score': 97.0},
    ]

    for v_data in violations_data:
        cam = v_data['camera']
        defaults = {
            'worker': v_data['worker'],
            'violation_type': v_data['violation_type'],
            'severity': v_data['severity'],
            'camera': cam,
            'camera_id_snapshot': cam.camera_id,
            'camera_name_snapshot': cam.camera_name,
            'site_id': cam.site_id,
            'building': cam.building,
            'floor': cam.floor,
            'zone': cam.zone,
            'source_file': v_data['source_file'],
            'status': v_data['status'],
            'review_status': v_data['review_status'],
            'confidence_score': v_data['confidence_score'],
            'resolved_by': v_data.get('resolved_by'),
        }
        vio, _ = Violation.objects.get_or_create(violation_id=v_data['violation_id'], defaults=defaults)
        Notification.objects.get_or_create(
            violation=vio,
            defaults={
                'message': f"Safety Alert: {vio.violation_type} at {vio.site_id} / {vio.zone} ({vio.camera_id_snapshot})",
                'is_read': vio.status == 'Resolved',
            }
        )
    print("[Seed] Seeded violation records & notifications.")

    # 7. Seed Media Library Records
    media_entries = [
        {'file_name': 'construction_1.mp4', 'file_type': 'video', 'file_path': 'videos/construction_1.mp4'},
        {'file_name': 'construction_2.mp4', 'file_type': 'video', 'file_path': 'videos/construction_2.mp4'},
        {'file_name': 'helmet_violation.mp4', 'file_type': 'video', 'file_path': 'videos/helmet_violation.mp4'},
        {'file_name': 'fire_alert.mp4', 'file_type': 'video', 'file_path': 'videos/fire_alert.mp4'},
        {'file_name': 'worker_with_helmet.jpg', 'file_type': 'image', 'file_path': 'images/worker_with_helmet.jpg'},
        {'file_name': 'worker_without_helmet.jpg', 'file_type': 'image', 'file_path': 'images/worker_without_helmet.jpg'},
        {'file_name': 'worker_without_vest.jpg', 'file_type': 'image', 'file_path': 'images/worker_without_vest.jpg'},
        {'file_name': 'fire.jpg', 'file_type': 'image', 'file_path': 'images/fire.jpg'},
    ]
    for m in media_entries:
        MediaFile.objects.get_or_create(
            file_name=m['file_name'],
            defaults={'file_type': m['file_type'], 'file_path': m['file_path'], 'detection_summary': {'status': 'Ready'}},
        )

    print("[Seed] Complete database seeding finished successfully!")


if __name__ == '__main__':
    seed()
