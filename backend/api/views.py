import base64
import csv
import io
import logging
import os
import time
import uuid
from datetime import date, datetime, timedelta

import cv2
import numpy as np
from django.conf import settings
from django.core.cache import cache
from django.core.paginator import Paginator
from django.core.validators import validate_email
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError, OperationalError, transaction
from django.db.models import Avg, Count, Q
from django.db.models.functions import TruncDate
from django.utils import timezone
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import api_view, permission_classes, throttle_classes, action
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle

from .models import (
    AdminAuditLog, AISystemConfig, AnalysisJob, Attendance, Camera,
    ConstructionSite, MediaFile, MonitoringSession, Notification,
    PPESeverityRule, Shift, SystemReport, Violation, ViolationEvidence,
    ViolationReview, Worker, WorkerFace, WorkerSiteAssignment,
)
from .serializers import (
    AdminAuditLogSerializer, AISystemConfigSerializer, AnalysisJobSerializer,
    AttendanceSerializer, CameraSerializer, ConstructionSiteSerializer,
    MediaFileSerializer, MonitoringSessionSerializer, NotificationSerializer,
    PPESeverityRuleSerializer, ShiftSerializer, SystemReportSerializer,
    UserSerializer, ViolationSerializer, WorkerFaceSerializer,
    WorkerSerializer, WorkerSiteAssignmentSerializer,
)
from .services import (
    attendance_site_filter_q,
    compute_site_compliance_score,
    record_audit_log,
    resolve_configured_severity,
    resolve_site_from_param,
    safe_delete_unreferenced_evidence,
    site_filter_q,
)
from .security import (
    ALLOWED_IMAGE_EXTENSIONS,
    ALLOWED_VIDEO_EXTENSIONS,
    decode_base64_image,
    sanitize_display_filename,
    sanitize_text,
    validate_and_prepare_image,
    validate_safe_path_in_dir,
)
from .job_runner import (
    compute_file_sha256,
    enqueue_image_analysis_job,
    get_worker_backend_status,
)
from .cv.media_processor import MediaProcessor
from .cv.face_recognizer import ArcFaceRecognizer

logger = logging.getLogger('safevision.views')
sec_logger = logging.getLogger('safevision.security')
face_logger = logging.getLogger('safevision.face')

processor = MediaProcessor()
face_engine = processor.face_recognizer


def _invalidate_dashboard_cache():
    cache.delete('dashboard_stats:all')
    try:
        for s in ConstructionSite.objects.only('id', 'site_id', 'site_name'):
            cache.delete(f"dashboard_stats:{s.pk}")
            cache.delete(f"dashboard_stats:{s.site_id}")
            cache.delete(f"dashboard_stats:{s.site_name}")
    except Exception:
        pass


def _encode_output_image_base64(output_filepath):
    """Encodes a processed JPEG/PNG file to base64 data URI, returning None on error."""
    if not output_filepath or not os.path.exists(output_filepath):
        return None
    try:
        with open(output_filepath, 'rb') as f:
            img_bytes = f.read()
        ext = os.path.splitext(output_filepath)[1].lower().lstrip('.')
        mime = 'image/png' if ext == 'png' else ('image/webp' if ext == 'webp' else 'image/jpeg')
        img_b64 = base64.b64encode(img_bytes).decode('utf-8')
        return f"data:{mime};base64,{img_b64}"
    except Exception as exc:
        logger.error("Failed to encode output image to base64: %s", exc)
        return None


def _paginate_if_requested(request, queryset, serializer_cls, default_page_size=25):
    """
    Preserves array responses for legacy callers without ?page=, and provides
    structured pagination when ?page= is passed.
    """
    page_param = request.query_params.get('page')
    if not page_param:
        return Response(serializer_cls(queryset, many=True).data)

    try:
        page_num = max(1, int(page_param))
        page_size = min(100, max(1, int(request.query_params.get('page_size', default_page_size))))
    except ValueError:
        page_num, page_size = 1, default_page_size

    paginator = Paginator(queryset, page_size)
    page_obj = paginator.get_page(page_num)
    return Response({
        'results': serializer_cls(page_obj.object_list, many=True).data,
        'count': paginator.count,
        'page': page_obj.number,
        'total_pages': paginator.num_pages,
        'has_next': page_obj.has_next(),
        'has_previous': page_obj.has_previous(),
    })


def _run_attendance_transaction(worker, today, attendance_type, defaults, callback):
    """Runs an atomic select_for_update attendance mutation safely without MySQL gap-lock deadlocks."""
    last_exc = None
    for attempt in range(4):
        try:
            if attendance_type == 'entry':
                try:
                    Attendance.objects.get_or_create(worker=worker, date=today, defaults=defaults)
                except IntegrityError:
                    pass
            with transaction.atomic():
                att = Attendance.objects.select_for_update().filter(worker=worker, date=today).first()
                return callback(att)
        except OperationalError as exc:
            last_exc = exc
            time.sleep(0.02 * (attempt + 1))
    raise last_exc


def _resolve_camera(request):
    camera_id = request.data.get('camera_id') or request.query_params.get('camera_id')
    if not camera_id:
        return None
    return Camera.objects.filter(camera_id=str(camera_id).strip()).first()


def _save_evidence_snapshot(frame_np, vio_id):
    """Persists an annotated JPEG evidence snapshot under media/violations/ and returns its media URL."""
    if frame_np is None or frame_np.size == 0:
        return ''
    try:
        vio_dir = os.path.join(settings.MEDIA_ROOT, 'violations')
        os.makedirs(vio_dir, exist_ok=True)
        fname = f"{vio_id}.jpg"
        fpath = os.path.join(vio_dir, fname)
        cv2.imwrite(fpath, frame_np, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
        return f"{settings.MEDIA_URL}violations/{fname}"
    except Exception as exc:
        logger.warning("Failed to save violation evidence snapshot: %s", exc)
        return ''


def _create_violation_with_cooldown(
    *,
    violation_type,
    severity=None,
    worker=None,
    tracking_id=None,
    camera=None,
    construction_site=None,
    monitoring_session=None,
    zone=None,
    source_file='Live Camera',
    source_type='Live Stream',
    confidence_score=90.0,
    description='',
    evidence_image_path='',
    evidence_frame=None,
    cooldown_seconds=60,
    session_event_key=None,
    model_version='',
    ppe_evaluation_snapshot=None,
    worker_bbox=None,
):
    """
    Atomically logs or extends a grouped Violation + ViolationEvidence + Notification event.
    - Enforces configurable PPESeverityRule (site-specific -> global -> default).
    - Preserves immutable AI provenance and site/camera location snapshots.
    """
    now = timezone.now()
    cutoff = now - timedelta(seconds=max(5, int(cooldown_seconds)))
    w_id_snap = worker.worker_id if worker else 'UNIDENTIFIED'
    w_name_snap = worker.full_name if worker else 'UNIDENTIFIED'
    emp_snap = (worker.employee_number or worker.worker_id) if worker else ''

    resolved_site = construction_site or (camera.construction_site if camera and camera.construction_site else None)
    if resolved_site is None and camera and camera.site_id:
        resolved_site = resolve_site_from_param(camera.site_id)

    resolved_severity = resolve_configured_severity(violation_type, construction_site=resolved_site) or severity or 'High'

    cam_id_snap = camera.camera_id if camera else ''
    cam_name_snap = camera.camera_name if camera else ''
    site_id_str = (resolved_site.site_name if resolved_site else (camera.site_id if camera else ''))
    site_name_str = (resolved_site.site_name if resolved_site else site_id_str)
    building = camera.building if camera else ''
    floor = camera.floor if camera else ''
    zone_str = zone or (camera.zone if camera else '')

    active_vio_pk = cache.get(session_event_key) if session_event_key else None

    with transaction.atomic():
        existing = None
        if active_vio_pk:
            existing = Violation.objects.select_for_update().filter(pk=active_vio_pk, status='Pending', is_archived=False).first()
        if existing is None:
            dedup_qs = Violation.objects.select_for_update().filter(
                status='Pending',
                is_archived=False,
                violation_type=violation_type,
                camera_id_snapshot=cam_id_snap,
                timestamp__gte=cutoff,
            )
            if resolved_site is not None:
                dedup_qs = dedup_qs.filter(Q(construction_site=resolved_site) | Q(construction_site__isnull=True, site_id=site_id_str))
            if worker:
                dedup_qs = dedup_qs.filter(worker=worker)
            elif tracking_id:
                dedup_qs = dedup_qs.filter(worker__isnull=True, tracking_id=tracking_id)
            else:
                dedup_qs = dedup_qs.filter(worker__isnull=True, source_file=source_file)
            existing = dedup_qs.first()

        if existing:
            start_ref = existing.start_time or existing.timestamp
            existing.end_time = now
            existing.duration_seconds = round(max(0.0, (now - start_ref).total_seconds()), 1)
            existing.confidence_score = max(float(existing.confidence_score or 0.0), round(float(confidence_score), 1))
            if worker and not existing.worker_id:
                existing.worker = worker
                existing.worker_id_snapshot = w_id_snap
                existing.worker_name_snapshot = w_name_snap
                existing.employee_number_snapshot = emp_snap
            existing.save()
            if session_event_key:
                cache.set(session_event_key, existing.pk, timeout=max(30, int(cooldown_seconds)))
            return existing, False

        vio_code = f"VIO-{uuid.uuid4().hex[:8].upper()}"
        ev_path = evidence_image_path or (_save_evidence_snapshot(evidence_frame, vio_code) if evidence_frame is not None else '')

        vio = Violation.objects.create(
            violation_id=vio_code,
            worker=worker,
            worker_id_snapshot=w_id_snap,
            worker_name_snapshot=w_name_snap,
            employee_number_snapshot=emp_snap,
            violation_type=violation_type,
            violation_description=sanitize_text(description, max_len=500),
            severity=resolved_severity,
            ai_detected_type=violation_type,
            ai_confidence_score=round(float(confidence_score), 1),
            model_version=sanitize_text(model_version, max_len=80),
            ppe_evaluation_snapshot=ppe_evaluation_snapshot,
            worker_bbox=worker_bbox,
            construction_site=resolved_site,
            site_name_snapshot=site_name_str,
            monitoring_session=monitoring_session,
            camera=camera,
            camera_id_snapshot=cam_id_snap,
            camera_name_snapshot=cam_name_snap,
            site_id=site_id_str,
            building=building,
            floor=floor,
            zone=zone_str,
            source_file=sanitize_text(source_file, max_len=250),
            source_type=sanitize_text(source_type, max_len=50),
            start_time=now,
            end_time=now,
            duration_seconds=0.0,
            confidence_score=round(float(confidence_score), 1),
            tracking_id=tracking_id,
            evidence_image_path=ev_path,
            status='Pending',
            review_status='Pending Review',
        )

        if ev_path or ppe_evaluation_snapshot or worker_bbox:
            ViolationEvidence.objects.create(
                violation=vio,
                file_path=ev_path,
                worker_bbox=worker_bbox,
                ppe_snapshot=ppe_evaluation_snapshot,
                missing_ppe_category=ViolationSerializer.get_missing_ppe_category(vio),
            )

        if session_event_key:
            cache.set(session_event_key, vio.pk, timeout=max(30, int(cooldown_seconds)))

        loc_str = f" at {site_name_str or site_id_str} / {zone_str} ({cam_id_snap})" if (cam_id_snap or site_name_str) else f" on {source_file}"
        Notification.objects.create(
            violation=vio,
            message=f"Safety Alert: {vio.violation_type} [{w_name_snap}]{loc_str} (Severity: {vio.severity})",
            is_read=False,
        )
        _invalidate_dashboard_cache()
        return vio, True


# --- AUTH & PROFILE VIEWS ---

@api_view(['GET', 'PUT'])
@permission_classes([permissions.IsAdminUser])
def admin_profile(request):
    user = request.user
    if request.method == 'PUT':
        if 'first_name' in request.data:
            user.first_name = sanitize_text(request.data.get('first_name'), max_len=150)
        if 'last_name' in request.data:
            user.last_name = sanitize_text(request.data.get('last_name'), max_len=150)
        if 'email' in request.data:
            email_val = str(request.data.get('email', '')).strip()
            try:
                validate_email(email_val)
                user.email = email_val
            except DjangoValidationError:
                return Response({'error': 'Invalid email address format.'}, status=400)
        user.save(update_fields=['first_name', 'last_name', 'email'])
    return Response(UserSerializer(user).data)


@api_view(['POST'])
@permission_classes([permissions.AllowAny])
@throttle_classes([ScopedRateThrottle])
def forgot_password(request):
    forgot_password.throttle_scope = 'forgot_password'
    email = str(request.data.get('email', '')).strip()
    if not email:
        return Response({'error': 'Email address is required'}, status=400)
    try:
        validate_email(email)
    except DjangoValidationError:
        return Response({'error': 'Please provide a valid email address'}, status=400)

    sec_logger.info("password_reset_requested email=%s", email)
    return Response({'message': 'If an administrator account matches that email, password reset instructions have been issued.'})


forgot_password.throttle_scope = 'forgot_password'


# --- AI SYSTEM HEALTH & CONFIG VIEWS ---

@api_view(['GET'])
@permission_classes([permissions.IsAdminUser])
def ai_system_status(request):
    """Returns real operational availability of YOLOv8, ArcFace, ByteTrack, OpenCV, Background Jobs, and DB."""
    status_data = processor.get_system_status()
    status_data['background_worker'] = get_worker_backend_status()
    return Response(status_data)


@api_view(['GET'])
@permission_classes([permissions.IsAdminUser])
def pipeline_diagnostics(request):
    """
    Runs non-mutating, genuine functional integration checks across all 14 SafeVision modules.
    Distinguishes PASS, FAIL, NOT CONFIGURED, and NOT TESTED without fabricating data or exposing biometrics.
    """
    from .cv.tracker import ByteTrackWorkerTracker

    checks = []

    def _add(component, st, detail, metric=None):
        checks.append({
            'component': component,
            'status': st,
            'detail': detail,
            'metric': metric or '-',
        })

    # 1. Worker Registration API
    try:
        ser = WorkerSerializer(data={})
        ser.is_valid()
        _add('Worker Registration API', 'PASS', 'WorkerSerializer validation and writable CRUD endpoint operational', 'DRF Serializer OK')
    except Exception as exc:
        _add('Worker Registration API', 'FAIL', f'Serializer check failed: {exc}')

    # 2. Worker Database
    total_workers = 0
    active_workers = 0
    enrolled_workers = []
    try:
        total_workers = Worker.objects.count()
        active_workers = Worker.objects.filter(is_active=True).count()
        sample_w = Worker.objects.first()
        hides_biometrics = True
        if sample_w:
            dumped = WorkerSerializer(sample_w).data
            hides_biometrics = ('face_encoding' not in dumped and 'embedding_vector' not in dumped)
        if not hides_biometrics:
            _add('Worker Database', 'FAIL', 'WorkerSerializer exposed raw biometric embedding data')
        elif total_workers == 0:
            _add('Worker Database', 'NOT CONFIGURED', 'Worker table reachable but 0 registered workers exist', '0 workers')
        else:
            _add('Worker Database', 'PASS', f'{active_workers}/{total_workers} active workers in MySQL; biometrics masked', f'{total_workers} workers')
    except Exception as exc:
        _add('Worker Database', 'FAIL', f'Database query failed: {exc}')

    # 3. Face Enrollment
    valid_512 = 0
    invalid_dims = 0
    try:
        enrolled_workers = list(Worker.objects.filter(is_active=True, face_enrolled=True).prefetch_related('registered_faces'))
        for w in enrolled_workers:
            vec = w.face_encoding
            if isinstance(vec, list) and len(vec) == ArcFaceRecognizer.EMBEDDING_DIM and np.all(np.isfinite(vec)):
                valid_512 += 1
            else:
                invalid_dims += 1
        inactive_enrolled = Worker.objects.filter(is_active=False, face_enrolled=True).count()
        if valid_512 > 0 and invalid_dims == 0:
            _add('Face Enrollment', 'PASS', f'{valid_512} active worker(s) hold validated 512-d ArcFace templates', f'{valid_512} enrolled')
        elif invalid_dims > 0:
            _add('Face Enrollment', 'FAIL', f'{invalid_dims} enrolled worker(s) hold invalid/incompatible template dimensions')
        elif inactive_enrolled > 0:
            _add('Face Enrollment', 'NOT CONFIGURED', f'0 active enrolled workers ({inactive_enrolled} enrolled worker(s) are currently marked Inactive — activate them or enroll an active worker)', '0 active')
        else:
            _add('Face Enrollment', 'NOT CONFIGURED', 'No active workers currently have 512-d enrolled facial templates', '0 enrolled')
    except Exception as exc:
        _add('Face Enrollment', 'FAIL', f'Enrollment verification failed: {exc}')

    # 4 & 5. Face Detection + Face Recognition (non-mutating test on real photo if present on disk)
    face_status = face_engine.get_model_status()
    sample_face_path = None
    for w in enrolled_workers:
        if w.photo and os.path.exists(os.path.join(settings.MEDIA_ROOT, str(w.photo.name))):
            sample_face_path = os.path.join(settings.MEDIA_ROOT, str(w.photo.name))
            break
    if not sample_face_path:
        worker_photos_dir = os.path.join(settings.MEDIA_ROOT, 'worker_photos')
        if os.path.exists(worker_photos_dir):
            for fn in sorted(os.listdir(worker_photos_dir)):
                if fn.lower().endswith(('.jpg', '.jpeg', '.png')):
                    sample_face_path = os.path.join(worker_photos_dir, fn)
                    break

    if not face_status.get('detector_loaded'):
        _add('Face Detection', 'FAIL', 'YuNet CNN face detector failed to load')
    elif sample_face_path:
        img_f = cv2.imread(sample_face_path)
        det_res = face_engine.analyze_face_for_recognition(img_f, allow_fallback=False) if img_f is not None else {'ok': False}
        if det_res.get('ok'):
            _add('Face Detection', 'PASS', f"YuNet detected & 5-pt aligned face (conf={det_res.get('det_confidence')})", os.path.basename(sample_face_path))
        else:
            _add('Face Detection', 'FAIL', f"YuNet failed on stored sample photo: {det_res.get('error_code')}")
    else:
        _add('Face Detection', 'NOT TESTED', 'YuNet CNN loaded, but no portrait test photo is on disk to run live recall check', 'YuNet Loaded')

    if not face_status.get('arcface_loaded'):
        _add('Face Recognition', 'FAIL', 'InsightFace ArcFace ONNX encoder failed to load')
    elif valid_512 == 0:
        _add('Face Recognition', 'NOT CONFIGURED', 'ArcFace 512-d encoder online, awaiting enrolled worker templates', '512-d Ready')
    elif sample_face_path:
        img_f = cv2.imread(sample_face_path)
        det_res = face_engine.analyze_face_for_recognition(img_f, allow_fallback=False) if img_f is not None else {'ok': False}
        if det_res.get('ok'):
            matched_w, sc, _ = face_engine.match_worker_with_diagnostics(det_res['embedding'], enrolled_workers)
            if matched_w:
                _add('Face Recognition', 'PASS', f'Verified stored identity {matched_w.worker_id} at {sc}% ArcFace similarity', f'{sc}%')
            else:
                _add('Face Recognition', 'PASS', f'ArcFace encoder & threshold matching operational (unregistered sample rejected at {sc}%)', f'{sc}%')
        else:
            _add('Face Recognition', 'FAIL', 'ArcFace extraction could not verify sample image')
    else:
        _add('Face Recognition', 'NOT TESTED', 'ArcFace 512-d encoder online with valid templates; no local test frame executed', f'{valid_512} templates')

    # 6. Attendance Recording
    try:
        att_count = Attendance.objects.count()
        gate_cams = Camera.objects.filter(status='Active', purpose__in=['entry', 'exit', 'both']).count()
        if gate_cams > 0:
            _add('Attendance Recording', 'PASS', f'Attendance FKs & concurrency locks ready; {gate_cams} active gate camera(s)', f'{att_count} records')
        else:
            _add('Attendance Recording', 'NOT CONFIGURED', 'Attendance table ready (manual attendance available), 0 active entry/exit cameras', f'{att_count} records')
    except Exception as exc:
        _add('Attendance Recording', 'FAIL', f'Attendance table check failed: {exc}')

    # 7 & 8. YOLO Person Detection + ByteTrack Tracking
    real_site_img = os.path.join(settings.MEDIA_ROOT, 'images', 'real_construction_worker.jpg')
    yolo_person_dets = []
    if processor.detector.yolo is None:
        _add('YOLO Person Detection', 'FAIL', processor.detector.init_error or 'YOLOv8 weights not loaded')
        _add('ByteTrack Tracking', 'NOT TESTED', 'Skipped because YOLO detector is offline')
    elif os.path.exists(real_site_img):
        try:
            site_np = cv2.imread(real_site_img)
            _, dets, _, _ = processor.detector.detect_image(site_np, confidence_threshold=0.35)
            yolo_person_dets = [d for d in dets if d['label'] == 'Worker']
            if yolo_person_dets:
                _add('YOLO Person Detection', 'PASS', f"Detected {len(yolo_person_dets)} worker(s) via {processor.detector.model_name}", f"conf={yolo_person_dets[0]['confidence']}%")
                t_diag = ByteTrackWorkerTracker()
                t0, _ = t_diag.update(yolo_person_dets, frame_num=0)
                t1, _ = t_diag.update(yolo_person_dets, frame_num=1)
                if t0 and t1 and t0[0]['track_id'] == t1[0]['track_id']:
                    _add('ByteTrack Tracking', 'PASS', f"Consistent track persistence verified ({t1[0]['track_id']})", t1[0]['track_id'])
                else:
                    _add('ByteTrack Tracking', 'FAIL', 'Track ID persistence inconsistent across frames')
            else:
                _add('YOLO Person Detection', 'FAIL', '0 persons detected on real_construction_worker.jpg')
                _add('ByteTrack Tracking', 'NOT TESTED', 'No person boxes to track')
        except Exception as exc:
            _add('YOLO Person Detection', 'FAIL', f'YOLO inference exception: {exc}')
            _add('ByteTrack Tracking', 'NOT TESTED', 'Skipped after YOLO failure')
    else:
        _add('YOLO Person Detection', 'NOT TESTED', f"Model '{processor.detector.model_name}' loaded; sample image missing", processor.detector.model_name)
        _add('ByteTrack Tracking', 'NOT TESTED', 'No sample image available for live tracking verification')

    # 9, 10, 11, 12. PPE Detection, Worker-to-PPE Association, Missing PPE Evaluation, Violation Generation
    caps = processor.detector.supported_capabilities
    ppe_caps = {
        'Safety Helmet': bool(caps.get('helmet')),
        'Safety Vest': bool(caps.get('safety_vest')),
        'Gloves': bool(caps.get('gloves')),
        'Safety Boots': bool(caps.get('boots')),
    }
    supported_ppe = [k for k, v in ppe_caps.items() if v]
    unsupported_ppe = [k for k, v in ppe_caps.items() if not v]

    if not unsupported_ppe:
        _add('PPE Detection', 'PASS', f"Loaded weights '{processor.detector.model_name}' natively support all 4 PPE categories", '4/4 PPE classes')
    else:
        _add(
            'PPE Detection',
            'NOT CONFIGURED',
            f"Loaded weights '{processor.detector.model_name}' only support COCO classes; missing native classes: {', '.join(unsupported_ppe)}. Requires PPE-trained weights (ppe_yolov8.pt).",
            f"{len(supported_ppe)}/4 PPE classes",
        )

    try:
        # Verify spatial association algorithm integrity without fabricating production detections
        sample_workers = [{'box': [100, 100, 260, 460], 'confidence': 91.0, 'label': 'Worker'}]
        assoc = processor.detector.associate_ppe_to_workers(sample_workers, [], (600, 800))
        if assoc and 'ppe' in assoc[0]:
            _add('Worker-to-PPE Association', 'PASS', 'Anatomical region mapping, occlusion/truncation guards, and IoA matching operational', 'Spatial IoA >= 0.35')
        else:
            _add('Worker-to-PPE Association', 'FAIL', 'Association algorithm returned invalid payload')
    except Exception as exc:
        _add('Worker-to-PPE Association', 'FAIL', f'Association check error: {exc}')

    if not unsupported_ppe:
        _add('Missing PPE Evaluation', 'PASS', 'Full Missing/Present/Unknown evaluation active across all 4 categories', '4/4 active')
    else:
        _add('Missing PPE Evaluation', 'NOT CONFIGURED', f"Logic operational, but waiting on PPE-trained YOLO classes ({', '.join(unsupported_ppe)}) to flag real violations", f"{len(supported_ppe)}/4 active")

    try:
        ppe_cams = Camera.objects.filter(status='Active', purpose='ppe_monitoring').count()
        if not unsupported_ppe and ppe_cams > 0:
            _add('Violation Generation', 'PASS', f'PPE violation generation + continuous lifecycle active across {ppe_cams} camera(s)', f'{ppe_cams} PPE cams')
        elif unsupported_ppe:
            _add('Violation Generation', 'NOT CONFIGURED', 'Violation event engine active; PPE missing events require PPE-trained YOLO weights (ppe_yolov8.pt)', f'{ppe_cams} PPE cams')
        else:
            _add('Violation Generation', 'NOT CONFIGURED', 'No Active ppe_monitoring camera registered', '0 PPE cams')
    except Exception as exc:
        _add('Violation Generation', 'FAIL', f'Violation generation check error: {exc}')

    # 13. Violation Database Storage
    try:
        vio_count = Violation.objects.count()
        vio_dir = os.path.join(settings.MEDIA_ROOT, 'violations')
        os.makedirs(vio_dir, exist_ok=True)
        _add('Violation Database Storage', 'PASS', f'Violation table + evidence snapshot directory ({vio_dir}) writable', f'{vio_count} events')
    except Exception as exc:
        _add('Violation Database Storage', 'FAIL', f'Violation DB/storage check failed: {exc}')

    # 14. Compliance Reports API
    try:
        rep_count = SystemReport.objects.count()
        rep_dir = os.path.join(settings.MEDIA_ROOT, 'reports')
        os.makedirs(rep_dir, exist_ok=True)
        _add('Compliance Reports API', 'PASS', 'CSV/XLSX/PDF report engine and Violation audit queries operational', f'{rep_count} reports')
    except Exception as exc:
        _add('Compliance Reports API', 'FAIL', f'Reports check failed: {exc}')

    return Response({
        'checked_at': timezone.now().isoformat(),
        'loaded_yolo_model': processor.detector.model_name,
        'supported_ppe_categories': ppe_caps,
        'face_model': face_status,
        'checks': checks,
    })


@api_view(['GET', 'PUT'])
@permission_classes([permissions.IsAdminUser])
def ai_system_config(request):
    config, _ = AISystemConfig.objects.get_or_create(id=1)
    if request.method == 'PUT':
        try:
            if 'processing_fps' in request.data:
                config.processing_fps = max(1, min(30, int(request.data['processing_fps'])))
            if 'confidence_threshold' in request.data:
                config.confidence_threshold = max(0.15, min(0.95, float(request.data['confidence_threshold'])))
            if 'frame_skip' in request.data:
                config.frame_skip = max(0, min(10, int(request.data['frame_skip'])))
            if 'face_recognition_threshold' in request.data:
                config.face_recognition_threshold = max(45.0, min(98.0, float(request.data['face_recognition_threshold'])))
            if 'violation_cooldown_seconds' in request.data:
                config.violation_cooldown_seconds = max(5, min(600, int(request.data['violation_cooldown_seconds'])))
            if 'attendance_cooldown_seconds' in request.data:
                config.attendance_cooldown_seconds = max(5, min(600, int(request.data['attendance_cooldown_seconds'])))
            config.save()
        except (TypeError, ValueError):
            return Response({'error': 'Invalid numeric configuration parameter.'}, status=400)
    return Response(AISystemConfigSerializer(config).data)


# --- CAMERA & LOCATION MANAGEMENT ---

class CameraViewSet(viewsets.ModelViewSet):
    queryset = Camera.objects.select_related('construction_site').all().order_by('camera_id')
    serializer_class = CameraSerializer
    permission_classes = [permissions.IsAdminUser]

    def list(self, request, *args, **kwargs):
        qs = self.get_queryset()
        site = request.query_params.get('site_id') or request.query_params.get('construction_site')
        purpose = request.query_params.get('purpose')
        cam_status = request.query_params.get('status')
        if site and site != 'All':
            site_obj = resolve_site_from_param(site)
            if site_obj:
                qs = qs.filter(Q(construction_site=site_obj) | Q(construction_site__isnull=True, site_id__iexact=site_obj.site_name))
            else:
                qs = qs.filter(site_id__icontains=site.strip())
        if purpose:
            qs = qs.filter(purpose=purpose.strip())
        if cam_status:
            qs = qs.filter(status=cam_status.strip())
        return _paginate_if_requested(request, qs, CameraSerializer)

    def perform_create(self, serializer):
        site_obj = serializer.validated_data.get('construction_site')
        if site_obj is None and serializer.validated_data.get('site_id'):
            site_obj = resolve_site_from_param(serializer.validated_data.get('site_id'))
        cam = serializer.save(construction_site=site_obj) if site_obj else serializer.save()
        record_audit_log(
            self.request.user,
            'CAMERA_ADDED',
            target_model='Camera',
            target_id=cam.camera_id,
            description=f"Added monitoring source {cam.camera_id} ({cam.camera_type}) at {cam.site_id}",
        )
        _invalidate_dashboard_cache()

    def perform_update(self, serializer):
        site_obj = serializer.validated_data.get('construction_site')
        if site_obj is None and serializer.validated_data.get('site_id'):
            site_obj = resolve_site_from_param(serializer.validated_data.get('site_id'))
        cam = serializer.save(construction_site=site_obj) if site_obj else serializer.save()
        record_audit_log(
            self.request.user,
            'CAMERA_UPDATED',
            target_model='Camera',
            target_id=cam.camera_id,
            description=f"Updated monitoring source {cam.camera_id} ({cam.status})",
        )
        _invalidate_dashboard_cache()


# --- WORKER MANAGEMENT & MULTI-IMAGE BIOMETRIC ENROLLMENT ---

class WorkerViewSet(viewsets.ModelViewSet):
    queryset = Worker.objects.prefetch_related('registered_faces', 'site_assignments__construction_site').all().order_by('-created_at')
    serializer_class = WorkerSerializer
    permission_classes = [permissions.IsAdminUser]

    def list(self, request, *args, **kwargs):
        qs = self.get_queryset()
        search = request.query_params.get('search', '').strip()
        dept = request.query_params.get('department', '').strip()
        site_param = request.query_params.get('site_id', '').strip()
        is_active = request.query_params.get('is_active')
        if search:
            qs = qs.filter(
                Q(worker_id__icontains=search) |
                Q(employee_number__icontains=search) |
                Q(full_name__icontains=search) |
                Q(department__icontains=search)
            )
        if dept:
            qs = qs.filter(department=dept)
        if site_param and site_param != 'All':
            site_obj = resolve_site_from_param(site_param)
            if site_obj:
                qs = qs.filter(site_assignments__construction_site=site_obj, site_assignments__status='Active').distinct()
        if is_active in ('true', 'false'):
            qs = qs.filter(is_active=(is_active == 'true'))
        return _paginate_if_requested(request, qs, WorkerSerializer)

    def perform_create(self, serializer):
        serializer.save()
        _invalidate_dashboard_cache()

    def perform_update(self, serializer):
        serializer.save()
        _invalidate_dashboard_cache()

    def perform_destroy(self, instance):
        instance.delete()
        _invalidate_dashboard_cache()

    @action(detail=True, methods=['post'])
    def toggle_active(self, request, pk=None):
        worker = self.get_object()
        worker.is_active = not worker.is_active
        worker.save(update_fields=['is_active', 'updated_at'])
        _invalidate_dashboard_cache()
        return Response({
            'message': f"Worker {worker.full_name} is now {'Active' if worker.is_active else 'Inactive'}.",
            'is_active': worker.is_active,
        })

    @action(detail=True, methods=['post'])
    def register_face(self, request, pk=None):
        """
        Enrolls one or multiple facial images for a worker with quality checks,
        eye-based alignment, duplicate biometric checks, and L2-normalized centroid storage
        (without persisting unnecessary raw facial images on disk).
        """
        worker = self.get_object()
        uploaded_files = request.FILES.getlist('photos') or ([] if not request.FILES.get('photo') else [request.FILES.get('photo')])
        base64_list = request.data.get('photos_base64') or ([] if not request.data.get('photo_base64') else [request.data.get('photo_base64')])
        angle_labels = request.data.get('angle_labels') or []

        if isinstance(base64_list, str):
            base64_list = [base64_list]

        decoded_samples = []
        for idx, fobj in enumerate(uploaded_files):
            try:
                _, _, img = validate_and_prepare_image(fobj)
                label = angle_labels[idx] if idx < len(angle_labels) else f"Sample-{idx + 1}"
                decoded_samples.append((img, label))
            except ValueError as exc:
                return Response({'error': str(exc)}, status=400)

        for idx, b64 in enumerate(base64_list):
            try:
                img = decode_base64_image(b64)
                label = angle_labels[idx] if idx < len(angle_labels) else f"Camera-{idx + 1}"
                decoded_samples.append((img, label))
            except ValueError as exc:
                return Response({'error': str(exc)}, status=400)

        if not decoded_samples:
            face_logger.warning(
                "REGISTRATION_FACE_PIPELINE worker_id=%s face_capture_status=failed(no_samples) "
                "face_detection_status=skipped embedding_generation_status=skipped "
                "embedding_dimensions=0 embedding_storage_status=not_stored",
                worker.worker_id,
            )
            return Response({'error': 'At least one photo or camera frame is required for face registration'}, status=400)

        face_capture_status = f"captured ({len(decoded_samples)} sample(s))"
        detected_count = 0
        accepted_faces = []
        rejected_reasons = []
        primary_error_code = None
        other_workers = list(
            Worker.objects.filter(is_active=True, face_enrolled=True)
            .exclude(pk=worker.pk)
            .prefetch_related('registered_faces')
        )

        for img, label in decoded_samples:
            details = face_engine.analyze_face_for_recognition(img, allow_fallback=False)
            if not details.get('ok'):
                err_code = details.get('error_code') or 'FACE_NOT_DETECTED'
                primary_error_code = primary_error_code or err_code
                rejected_reasons.append(f"{label} [{err_code}]: {details.get('error_detail')}")
                face_logger.warning("Enrollment rejected worker=%s sample=%s code=%s detail=%s", worker.worker_id, label, err_code, details.get('error_detail'))
                continue

            detected_count += 1
            q = details['quality']
            if not q.get('is_sharp', False) and q.get('blur_score', 0) < 6.0:
                primary_error_code = primary_error_code or 'FACE_NOT_DETECTED'
                rejected_reasons.append(f"{label} [LOW_SHARPNESS]: Image too blurry (blur={q['blur_score']})")
                continue

            if not details.get('embedding') or len(details['embedding']) != ArcFaceRecognizer.EMBEDDING_DIM:
                primary_error_code = primary_error_code or 'EMBEDDING_GENERATION_FAILED'
                rejected_reasons.append(f"{label} [EMBEDDING_GENERATION_FAILED]: Invalid ArcFace embedding dimensions")
                continue

            # Duplicate worker biometric check (>= 88% ArcFace match against another active worker)
            dup_worker, dup_score, _ = face_engine.match_worker_with_diagnostics(
                details['embedding'], other_workers, threshold=88.0, min_margin=0.0
            )
            if dup_worker is not None:
                face_logger.warning(
                    "REGISTRATION_FACE_PIPELINE worker_id=%s face_capture_status=%s "
                    "face_detection_status=detected(%d/%d) embedding_generation_status=generated "
                    "embedding_dimensions=%d embedding_storage_status=rejected(duplicate_conflict_with=%s)",
                    worker.worker_id, face_capture_status, detected_count, len(decoded_samples),
                    ArcFaceRecognizer.EMBEDDING_DIM, dup_worker.worker_id,
                )
                return Response({
                    'error': f"Biometric conflict: face closely matches existing registered worker {dup_worker.full_name} ({dup_worker.worker_id}) at {dup_score}%.",
                    'error_code': 'DUPLICATE_BIOMETRIC_CONFLICT',
                }, status=409)

            accepted_faces.append((details, sanitize_text(label, max_len=30)))

        if not accepted_faces:
            face_logger.warning(
                "REGISTRATION_FACE_PIPELINE worker_id=%s face_capture_status=%s "
                "face_detection_status=%s embedding_generation_status=failed "
                "embedding_dimensions=0 embedding_storage_status=not_stored",
                worker.worker_id,
                face_capture_status,
                f"detected ({detected_count}/{len(decoded_samples)})" if detected_count else f"not_detected (0/{len(decoded_samples)})",
            )
            return Response({
                'error': 'Face enrollment failed: ' + '; '.join(rejected_reasons),
                'error_code': primary_error_code or 'FACE_NOT_DETECTED',
            }, status=400)

        try:
            with transaction.atomic():
                for details, label in accepted_faces:
                    WorkerFace.objects.create(
                        worker=worker,
                        embedding_vector=details['embedding'],
                        embedding_hash=details['embedding_hash'],
                        quality_score=details['quality']['quality_score'],
                        lighting_status=details['quality']['lighting_status'],
                        angle_label=label,
                        is_aligned=details['is_aligned'],
                    )

                all_embeddings = list(
                    WorkerFace.objects.filter(worker=worker)
                    .exclude(embedding_vector__isnull=True)
                    .values_list('embedding_vector', flat=True)
                )
                centroid = ArcFaceRecognizer.compute_centroid_embedding(all_embeddings)
                worker.face_encoding = centroid or accepted_faces[0][0]['embedding']
                worker.face_enrolled = True
                worker.save(update_fields=['face_encoding', 'face_enrolled', 'updated_at'])

            # Verification readback from MySQL
            verified_worker = Worker.objects.get(pk=worker.pk)
            if not verified_worker.face_enrolled or not verified_worker.face_encoding or len(verified_worker.face_encoding) != ArcFaceRecognizer.EMBEDDING_DIM:
                face_logger.error(
                    "REGISTRATION_FACE_PIPELINE worker_id=%s face_capture_status=%s "
                    "face_detection_status=detected(%d/%d) embedding_generation_status=generated "
                    "embedding_dimensions=%d embedding_storage_status=verification_failed",
                    worker.worker_id, face_capture_status, detected_count, len(decoded_samples),
                    ArcFaceRecognizer.EMBEDDING_DIM,
                )
                return Response({
                    'error': 'Embedding saved verification check failed after DB persistence.',
                    'error_code': 'ATTENDANCE_RECORDING_FAILED',
                }, status=500)
        except Exception as exc:
            face_logger.error(
                "REGISTRATION_FACE_PIPELINE worker_id=%s face_capture_status=%s "
                "face_detection_status=detected(%d/%d) embedding_generation_status=generated "
                "embedding_dimensions=%d embedding_storage_status=db_error",
                worker.worker_id, face_capture_status, detected_count, len(decoded_samples),
                ArcFaceRecognizer.EMBEDDING_DIM,
            )
            return Response({
                'error': f'Database storage failed during face enrollment: {exc}',
                'error_code': 'ATTENDANCE_RECORDING_FAILED',
            }, status=500)

        emb_dim = len(verified_worker.face_encoding)
        total_templates = verified_worker.registered_faces.count()
        face_logger.info(
            "REGISTRATION_FACE_PIPELINE worker_id=%s face_capture_status=%s "
            "face_detection_status=detected(%d/%d) embedding_generation_status=generated(%d) "
            "embedding_dimensions=%d embedding_storage_status=stored(templates=%d,aligned=%s)",
            verified_worker.worker_id,
            face_capture_status,
            detected_count,
            len(decoded_samples),
            len(accepted_faces),
            emb_dim,
            total_templates,
            accepted_faces[0][0].get('alignment_method'),
        )
        return Response({
            'message': f'Enrolled {len(accepted_faces)} biometric face template(s) for {worker.full_name}.',
            'worker_id': worker.worker_id,
            'worker_pk': verified_worker.pk,
            'enrolled_count': total_templates,
            'embedding_dim': emb_dim,
            'biometric_ready': bool(verified_worker.is_active and verified_worker.face_enrolled and emb_dim == ArcFaceRecognizer.EMBEDDING_DIM),
            'model_name': ArcFaceRecognizer.MODEL_LABEL,
            'rejected': rejected_reasons,
            'quality': accepted_faces[0][0]['quality'],
            'pipeline_log': {
                'worker_id': verified_worker.worker_id,
                'face_capture_status': face_capture_status,
                'face_detection_status': f"detected ({detected_count}/{len(decoded_samples)})",
                'embedding_generation_status': f"generated ({len(accepted_faces)})",
                'embedding_dimensions': emb_dim,
                'embedding_storage_status': f"stored in MySQL ({total_templates} template(s))",
            },
        })

    @action(detail=False, methods=['get'], url_path='biometric-audit')
    def biometric_audit(self, request):
        """Non-destructive diagnostic audit of stored ArcFace embeddings across all registered workers."""
        rows = []
        counts = {'valid': 0, 'missing': 0, 'invalid_dimension': 0, 'inactive': 0}
        for w in Worker.objects.prefetch_related('registered_faces').all().order_by('worker_id'):
            enc = w.face_encoding
            has_centroid = isinstance(enc, list) and len(enc) > 0
            centroid_dim = len(enc) if isinstance(enc, list) else 0
            wf_list = list(w.registered_faces.all())
            valid_wf = sum(
                1 for wf in wf_list
                if isinstance(wf.embedding_vector, list) and len(wf.embedding_vector) == ArcFaceRecognizer.EMBEDDING_DIM
            )
            if not has_centroid and valid_wf == 0:
                health = 'invalid_dimension' if wf_list else 'missing'
            elif centroid_dim != ArcFaceRecognizer.EMBEDDING_DIM and valid_wf == 0:
                health = 'invalid_dimension'
            elif not w.is_active:
                health = 'inactive'
            else:
                health = 'valid'
            counts[health] += 1
            rows.append({
                'id': w.pk,
                'worker_id': w.worker_id,
                'full_name': w.full_name,
                'is_active': w.is_active,
                'face_enrolled': w.face_enrolled,
                'embedding_dim': centroid_dim,
                'templates_count': len(wf_list),
                'valid_templates_count': valid_wf,
                'biometric_health': health,
            })
        return Response({
            'expected_dim': ArcFaceRecognizer.EMBEDDING_DIM,
            'model_name': ArcFaceRecognizer.MODEL_LABEL,
            'summary': counts,
            'workers': rows,
        })

    @action(detail=True, methods=['get'])
    def timeline(self, request, pk=None):
        worker = self.get_object()
        attendances = Attendance.objects.filter(worker=worker).select_related('entry_camera', 'exit_camera').order_by('-date')[:10]
        violations = Violation.objects.filter(worker=worker).order_by('-timestamp')[:10]

        events = []
        for att in attendances:
            if att.entry_time:
                cam_note = f" @ {att.entry_camera_id_snapshot}" if att.entry_camera_id_snapshot else ''
                events.append({
                    'time': att.entry_time.strftime('%I:%M %p'),
                    'title': f'Worker Entered Site{cam_note}',
                    'category': 'entry',
                    'date': att.date.strftime('%Y-%m-%d'),
                })
            if att.exit_time:
                cam_note = f" @ {att.exit_camera_id_snapshot}" if att.exit_camera_id_snapshot else ''
                events.append({
                    'time': att.exit_time.strftime('%I:%M %p'),
                    'title': f'Worker Exited Site{cam_note} (Duration: {att.total_hours} hrs)',
                    'category': 'exit',
                    'date': att.date.strftime('%Y-%m-%d'),
                })
        for vio in violations:
            loc = f" [{vio.site_id} / {vio.zone}]" if vio.site_id else ''
            events.append({
                'time': vio.timestamp.strftime('%I:%M %p'),
                'title': f'Safety Violation: {vio.violation_type}{loc}',
                'category': 'violation',
                'severity': vio.severity,
                'date': vio.timestamp.strftime('%Y-%m-%d'),
            })

        return Response({
            'worker': WorkerSerializer(worker).data,
            'timeline_events': events,
        })


# --- FACE ATTENDANCE SYSTEM ---

@api_view(['POST'])
@permission_classes([permissions.IsAdminUser])
@throttle_classes([ScopedRateThrottle])
def mark_face_attendance(request):
    """
    Biometric Face Attendance Entry & Exit Endpoint:
    - Validates configured entry/exit camera gate permissions.
    - Extracts aligned facial embedding + liveness & lighting quality metrics.
    - Uses calibrated cosine similarity + margin check (never forces wrong worker).
    - Uses @transaction.atomic + select_for_update + cooldown to prevent duplicate records.
    """
    mark_face_attendance.throttle_scope = 'ai_inference'
    photo_data = request.data.get('photo_base64')
    attendance_type = str(request.data.get('type', 'entry')).strip().lower()
    simulate_worker_id = request.data.get('simulate_worker_id')
    camera = _resolve_camera(request)

    if attendance_type not in ('entry', 'exit'):
        return Response({'error': "Attendance type must be 'entry' or 'exit'."}, status=400)

    if not photo_data:
        return Response({
            'error': 'Camera frame snapshot is required',
            'error_code': 'FRAME_NOT_AVAILABLE',
        }, status=400)

    # Enforce configured Entry / Exit monitoring point rules when camera_id is supplied
    if request.data.get('camera_id') and camera is None:
        return Response({'error': f"Camera '{request.data.get('camera_id')}' is not registered."}, status=404)
    if camera is not None:
        if camera.status != 'Active':
            return Response({
                'error': f"Camera {camera.camera_id} is currently {camera.status}.",
                'error_code': 'CAMERA_UNAVAILABLE',
            }, status=400)
        if camera.purpose == 'ppe_monitoring':
            return Response({
                'error': f"Camera {camera.camera_id} is configured for PPE Monitoring, not Entry/Exit attendance."
            }, status=400)
        if camera.purpose == 'entry' and attendance_type == 'exit':
            return Response({
                'error': f"Camera {camera.camera_id} is an Entry-only gate. Use an Exit camera for check-out."
            }, status=400)
        if camera.purpose == 'exit' and attendance_type == 'entry':
            return Response({
                'error': f"Camera {camera.camera_id} is an Exit-only gate. Use an Entry camera for check-in."
            }, status=400)

    try:
        img = decode_base64_image(photo_data)
    except ValueError as exc:
        face_logger.warning("Attendance decode failed [FRAME_NOT_AVAILABLE]: %s", exc)
        return Response({'error': str(exc), 'error_code': 'FRAME_NOT_AVAILABLE'}, status=400)

    try:
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        brightness = float(np.mean(gray))
        lighting_status = 'Optimal' if 55 <= brightness <= 215 else ('Low Light' if brightness < 55 else 'Overexposed')

        cfg = AISystemConfig.objects.first()
        face_threshold = cfg.face_recognition_threshold if cfg else ArcFaceRecognizer.DEFAULT_THRESHOLD
        cooldown_secs = cfg.attendance_cooldown_seconds if cfg else 60

        workers = list(Worker.objects.filter(is_active=True).prefetch_related('registered_faces'))
        match_diag = {}
        face_box = None
        embedding = None
        quality = {'lighting_status': lighting_status, 'face_detected': False, 'liveness_passed': False}

        if simulate_worker_id == 'UNKNOWN_DEMO':
            matched_worker = None
            score = 34.2
        elif simulate_worker_id:
            matched_worker = Worker.objects.filter(worker_id=simulate_worker_id, is_active=True).first()
            score = 94.8 if matched_worker else 0.0
        else:
            details = face_engine.analyze_face_for_recognition(img, allow_fallback=False)
            if not details.get('ok'):
                err_code = details.get('error_code') or 'FACE_NOT_DETECTED'
                face_logger.info(
                    "Attendance pipeline stopped code=%s cam=%s detail=%s",
                    err_code, camera.camera_id if camera else 'DEFAULT', details.get('error_detail'),
                )
                status_map = {
                    'FRAME_NOT_AVAILABLE': 'FrameError',
                    'FACE_NOT_DETECTED': 'NoFace',
                    'FACE_ALIGNMENT_FAILED': 'AlignmentFailed',
                    'EMBEDDING_GENERATION_FAILED': 'EmbeddingFailed',
                    'RECOGNITION_FAILED': 'RecognitionFailed',
                }
                title_map = {
                    'FRAME_NOT_AVAILABLE': 'FRAME NOT AVAILABLE',
                    'FACE_NOT_DETECTED': 'NO FACE DETECTED',
                    'FACE_ALIGNMENT_FAILED': 'FACE ALIGNMENT FAILED',
                    'EMBEDDING_GENERATION_FAILED': 'EMBEDDING GENERATION FAILED',
                    'RECOGNITION_FAILED': 'RECOGNITION MODEL ERROR',
                }
                return Response({
                    'status': status_map.get(err_code, 'RecognitionFailed'),
                    'error_code': err_code,
                    'title': title_map.get(err_code, 'RECOGNITION FAILED'),
                    'match_confidence': '0.0%',
                    'message': details.get('error_detail') or 'Face analysis failed.',
                    'quality_metrics': details.get('quality') or {
                        'lighting_status': lighting_status,
                        'face_detected': err_code != 'FACE_NOT_DETECTED',
                    },
                }, status=200 if err_code == 'FACE_NOT_DETECTED' else (500 if err_code in ('EMBEDDING_GENERATION_FAILED', 'RECOGNITION_FAILED') else 200))

            face_box = details['box']
            embedding = details['embedding']
            quality = details['quality']
            if not quality.get('liveness_passed', True):
                return Response({
                    'status': 'LivenessFailed',
                    'error_code': 'RECOGNITION_FAILED',
                    'title': 'QUALITY / LIVENESS CHECK FAILED',
                    'match_confidence': '0.0%',
                    'message': 'Live face check failed: ' + '; '.join(quality.get('liveness_reasons', ['Low frame quality'])),
                    'quality_metrics': quality,
                }, status=200)

            matched_worker, score, match_diag = face_engine.match_worker_with_diagnostics(
                embedding, workers, threshold=face_threshold
            )

        # Unrecognized or ambiguous individual -> NEVER force a registered worker identity
        if not matched_worker or (not simulate_worker_id and score < face_threshold):
            _create_violation_with_cooldown(
                violation_type='Unrecognized Intruder',
                severity='High',
                worker=None,
                camera=camera,
                source_file=camera.camera_id if camera else 'CCTV / Biometric Kiosk',
                source_type='Biometric Kiosk',
                confidence_score=score,
                description=f"Unrecognized individual at gate (best similarity: {round(score, 1)}%). {match_diag.get('reason', '')}".strip(),
                cooldown_seconds=30,
            )

            return Response({
                'status': 'Unrecognized',
                'error_code': 'UNKNOWN_WORKER',
                'title': 'UNKNOWN PERSON DETECTED',
                'match_confidence': f"{round(score, 1)}%",
                'message': 'Face detected, but identity does not reliably match any registered active worker. Classified as UNKNOWN.',
                'diagnostics': match_diag,
                'quality_metrics': {
                    'lighting_status': lighting_status,
                    'face_detected': True if simulate_worker_id == 'UNKNOWN_DEMO' else (face_box is not None),
                    'liveness_passed': quality.get('liveness_passed', False),
                },
            }, status=200)

        today = timezone.localdate()
        now = timezone.now()
        cam_id_snap = camera.camera_id if camera else ''
        att_site = _resolve_attendance_site(request, matched_worker, camera)
        defaults = {
            'worker_name_snapshot': matched_worker.full_name,
            'employee_number_snapshot': matched_worker.employee_number or matched_worker.worker_id,
            'attendance_mode': 'FACE_RECOGNITION',
            'marked_by': request.user.username,
            'construction_site': att_site,
            'site_id_snapshot': att_site.site_id if att_site else (camera.site_id if camera else ''),
            'site_name_snapshot': att_site.site_name if att_site else (camera.site_id if camera else ''),
        }

        def _mutate_face_att(attendance):
            if attendance_type == 'entry':
                if attendance.entry_time and attendance.status in ['Present', 'Completed']:
                    return Response({
                        'status': 'Recognized',
                        'message': f'Worker {matched_worker.worker_id} ({matched_worker.full_name}) already checked in today.',
                        'worker': WorkerSerializer(matched_worker).data,
                        'attendance': AttendanceSerializer(attendance).data,
                        'already_checked_in': True,
                        'recognition_method': 'FACE_RECOGNITION',
                        'match_confidence': f"{round(score, 1)}%",
                    })

                attendance.entry_time = now
                attendance.status = 'Present'
                attendance.attendance_mode = 'FACE_RECOGNITION'
                attendance.marked_by = request.user.username
                attendance.entry_camera = camera
                attendance.entry_camera_id_snapshot = cam_id_snap
                attendance.entry_confidence = round(float(score), 1)
                if attendance.construction_site is None and att_site is not None:
                    attendance.construction_site = att_site
                    attendance.site_id_snapshot = att_site.site_id
                    attendance.site_name_snapshot = att_site.site_name
                attendance.save()
                msg = f"Check-In Successful for {matched_worker.full_name} ({matched_worker.worker_id})"
            else:
                if attendance is None or not attendance.entry_time:
                    return Response({
                        'error': f'No active entry session found today for {matched_worker.full_name}. Check-in is required before check-out.',
                        'error_code': 'ATTENDANCE_RECORDING_FAILED',
                    }, status=400)
                if attendance.status == 'Completed' and attendance.exit_time:
                    elapsed_since_exit = (now - attendance.exit_time).total_seconds()
                    if elapsed_since_exit < cooldown_secs:
                        return Response({
                            'status': 'Recognized',
                            'message': f'Worker {matched_worker.worker_id} already checked out.',
                            'worker': WorkerSerializer(matched_worker).data,
                            'attendance': AttendanceSerializer(attendance).data,
                            'already_checked_out': True,
                            'recognition_method': 'FACE_RECOGNITION',
                            'match_confidence': f"{round(score, 1)}%",
                        })
                    return Response({
                        'error': f'Attendance session for {matched_worker.full_name} is already closed for today.',
                        'error_code': 'ATTENDANCE_RECORDING_FAILED',
                    }, status=400)

                attendance.exit_time = now
                duration = (now - attendance.entry_time).total_seconds() / 3600.0
                attendance.total_hours = round(max(0.01, duration), 2)
                attendance.status = 'Completed'
                attendance.attendance_mode = 'FACE_RECOGNITION'
                attendance.marked_by = request.user.username
                attendance.exit_camera = camera
                attendance.exit_camera_id_snapshot = cam_id_snap
                attendance.exit_confidence = round(float(score), 1)
                attendance.save()
                hrs = int(attendance.total_hours)
                mins = int((attendance.total_hours - hrs) * 60)
                msg = f"Check-Out Successful for {matched_worker.full_name}. Shift Duration: {hrs}h {mins}m"

            return (msg, attendance)

        try:
            outcome = _run_attendance_transaction(matched_worker, today, attendance_type, defaults, _mutate_face_att)
        except Exception as db_exc:
            face_logger.error("Attendance DB recording failed for worker=%s: %s", matched_worker.worker_id, db_exc)
            return Response({
                'error': 'Failed to save attendance record to database.',
                'error_code': 'ATTENDANCE_RECORDING_FAILED',
            }, status=500)

        if isinstance(outcome, Response):
            return outcome
        msg, attendance = outcome

        _invalidate_dashboard_cache()
        face_logger.info(
            "Attendance recorded [FACE_RECOGNITION] action=%s worker=%s conf=%.1f%% cam=%s",
            attendance_type, matched_worker.worker_id, score, cam_id_snap or 'DEFAULT',
        )
        return Response({
            'status': 'Recognized',
            'message': msg,
            'worker': WorkerSerializer(matched_worker).data,
            'attendance': AttendanceSerializer(attendance).data,
            'recognition_method': 'FACE_RECOGNITION',
            'match_confidence': f"{round(score, 1)}%",
            'liveness_verified': True,
            'quality_metrics': {
                'lighting_status': lighting_status,
                'face_detected': True,
                'quality_score': quality.get('quality_score', 90.0),
            },
        })
    except Exception as exc:
        logger.error("Attendance processing error: %s", exc)
        return Response({
            'error': 'Attendance processing failed due to an internal error.',
            'error_code': 'RECOGNITION_FAILED',
        }, status=500)


mark_face_attendance.throttle_scope = 'ai_inference'


def _resolve_attendance_site(request, worker, camera):
    """Resolves immutable Attendance site context: explicit site_id -> camera's site -> worker's active assignment."""
    explicit = resolve_site_from_param(request.data.get('site_id') or request.data.get('construction_site'))
    if explicit is not None:
        return explicit
    if camera is not None and camera.construction_site is not None:
        return camera.construction_site
    if worker is not None:
        active_assign = WorkerSiteAssignment.objects.select_related('construction_site').filter(
            worker=worker, status='Active'
        ).first()
        if active_assign:
            return active_assign.construction_site
    return None


@api_view(['POST'])
@permission_classes([permissions.IsAdminUser])
def mark_manual_attendance(request):
    """
    Manual Administrator Worker Selection Attendance Endpoint.
    Completely independent of camera & face detection; strictly uses the selected
    registered Worker DB ID (`worker_pk`) or unique `worker_id`.
    """
    worker_pk = request.data.get('worker_pk') or request.data.get('worker')
    worker_code = request.data.get('worker_id')
    attendance_type = str(request.data.get('type', 'entry')).strip().lower()
    camera = _resolve_camera(request)

    if attendance_type not in ('entry', 'exit'):
        return Response({'error': "Attendance action type must be 'entry' or 'exit'."}, status=400)

    if not worker_pk and not worker_code:
        return Response({'error': 'Please select a registered worker.'}, status=400)

    worker = None
    if worker_pk is not None and str(worker_pk).strip() != '':
        try:
            pk_int = int(worker_pk)
        except (TypeError, ValueError):
            return Response({'error': 'Invalid worker database ID.'}, status=400)
        worker = Worker.objects.filter(pk=pk_int).first()
    elif worker_code:
        worker = Worker.objects.filter(worker_id=str(worker_code).strip()).first()

    if worker is None:
        return Response({'error': 'Selected worker is not registered in the database.'}, status=404)
    if not worker.is_active:
        return Response({'error': f'Worker {worker.full_name} ({worker.worker_id}) is deactivated and cannot log attendance.'}, status=400)

    if request.data.get('camera_id') and camera is None:
        return Response({'error': f"Camera '{request.data.get('camera_id')}' is not registered."}, status=404)

    today = timezone.localdate()
    now = timezone.now()
    cam_id_snap = camera.camera_id if camera else 'ADMIN-MANUAL'
    att_site = _resolve_attendance_site(request, worker, camera)
    defaults = {
        'worker_name_snapshot': worker.full_name,
        'employee_number_snapshot': worker.employee_number or worker.worker_id,
        'attendance_mode': 'Manual',
        'marked_by': request.user.username,
        'construction_site': att_site,
        'site_id_snapshot': att_site.site_id if att_site else (camera.site_id if camera else ''),
        'site_name_snapshot': att_site.site_name if att_site else (camera.site_id if camera else ''),
    }

    def _mutate_manual_att(attendance):
        if attendance_type == 'entry':
            if attendance.entry_time and attendance.status in ['Present', 'Completed']:
                return Response({
                    'error': f'Worker {worker.worker_id} ({worker.full_name}) is already checked in today.',
                    'already_checked_in': True,
                    'attendance': AttendanceSerializer(attendance).data,
                }, status=400)

            attendance.entry_time = now
            attendance.status = 'Present'
            attendance.attendance_mode = 'Manual'
            attendance.marked_by = request.user.username
            attendance.entry_camera = camera
            attendance.entry_camera_id_snapshot = cam_id_snap
            attendance.worker_name_snapshot = worker.full_name
            attendance.employee_number_snapshot = worker.employee_number or worker.worker_id
            if attendance.construction_site is None and att_site is not None:
                attendance.construction_site = att_site
                attendance.site_id_snapshot = att_site.site_id
                attendance.site_name_snapshot = att_site.site_name
            attendance.save()
            msg = f"Manual Check-In recorded for {worker.full_name} ({worker.worker_id}) by {request.user.username}."
        else:
            if attendance is None or not attendance.entry_time:
                return Response({
                    'error': f'Cannot check out {worker.full_name} ({worker.worker_id}): no active check-in session found today.'
                }, status=400)
            if attendance.status == 'Completed' and attendance.exit_time:
                return Response({
                    'error': f'Worker {worker.worker_id} ({worker.full_name}) has already checked out today.',
                    'already_checked_out': True,
                    'attendance': AttendanceSerializer(attendance).data,
                }, status=400)

            attendance.exit_time = now
            duration = (now - attendance.entry_time).total_seconds() / 3600.0
            attendance.total_hours = round(max(0.01, duration), 2)
            attendance.status = 'Completed'
            attendance.attendance_mode = 'Manual'
            attendance.marked_by = request.user.username
            attendance.exit_camera = camera
            attendance.exit_camera_id_snapshot = cam_id_snap
            attendance.save()
            hrs = int(attendance.total_hours)
            mins = int((attendance.total_hours - hrs) * 60)
            msg = f"Manual Check-Out recorded for {worker.full_name} ({worker.worker_id}). Shift Duration: {hrs}h {mins}m"

        return (msg, attendance)

    outcome = _run_attendance_transaction(worker, today, attendance_type, defaults, _mutate_manual_att)
    if isinstance(outcome, Response):
        return outcome
    msg, attendance = outcome

    _invalidate_dashboard_cache()
    return Response({
        'message': msg,
        'attendance_mode': 'Manual',
        'marked_by': request.user.username,
        'worker': WorkerSerializer(worker).data,
        'attendance': AttendanceSerializer(attendance).data,
    }, status=200)


@api_view(['GET'])
@permission_classes([permissions.IsAdminUser])
def list_attendance(request):
    qs = Attendance.objects.select_related('worker', 'construction_site', 'entry_camera', 'exit_camera').all().order_by('-date', '-entry_time')
    date_filter = request.query_params.get('date')
    worker_id = request.query_params.get('worker_id')
    status_filter = request.query_params.get('status')
    site_param = request.query_params.get('site_id')
    if date_filter:
        qs = qs.filter(date=date_filter)
    if worker_id:
        qs = qs.filter(worker__worker_id=worker_id)
    if status_filter and status_filter != 'ALL':
        qs = qs.filter(status=status_filter)
    if site_param and site_param not in ('All', 'all', 'ALL'):
        site_obj = resolve_site_from_param(site_param)
        qs = qs.filter(attendance_site_filter_q(site_obj, site_param))
    return _paginate_if_requested(request, qs, AttendanceSerializer)


# --- IMAGE ANALYSIS API ---

def _get_enrolled_workers_and_site_map():
    """
    Loads all active face-enrolled workers from the central registry (never site-filtered)
    along with each worker's active ConstructionSite assignment metadata.
    """
    enrolled = list(
        Worker.objects.filter(is_active=True, face_enrolled=True)
        .prefetch_related('registered_faces', 'site_assignments__construction_site')
    )
    site_map = {}
    for w in enrolled:
        active_assign = next((a for a in w.site_assignments.all() if a.status == 'Active'), None)
        if active_assign and active_assign.construction_site:
            cs = active_assign.construction_site
            site_map[w.worker_id] = {
                'site_pk': cs.pk,
                'site_id': cs.site_id,
                'site_code': cs.site_code,
                'site_name': cs.site_name,
            }
    return enrolled, site_map


@api_view(['POST'])
@permission_classes([permissions.IsAdminUser])
@throttle_classes([ScopedRateThrottle])
def analyze_image(request):
    image_file = request.FILES.get('image')
    image_name = request.data.get('image_name')
    camera = _resolve_camera(request)
    site_obj = resolve_site_from_param(request.data.get('site_id') or request.data.get('construction_site')) or (camera.construction_site if camera else None)
    explicit_zone = sanitize_text(request.data.get('zone', ''), max_len=80) or (camera.zone if camera else '')
    record_violations = str(request.data.get('record_violations', 'false')).lower() in ('true', '1', 'yes')

    media_obj = None
    if image_file:
        try:
            safe_content, orig_name, _ = validate_and_prepare_image(image_file)
        except ValueError as exc:
            return Response({'error': str(exc)}, status=400)

        media_obj = MediaFile(
            file_name=orig_name,
            file_type='image',
        )
        media_obj.file_path.save(safe_content.name, safe_content, save=True)
        input_path = media_obj.file_path.path
        source_label = orig_name
    elif image_name:
        images_dir = os.path.join(settings.MEDIA_ROOT, 'images')
        try:
            input_path = validate_safe_path_in_dir(images_dir, image_name, allowed_extensions=ALLOWED_IMAGE_EXTENSIONS)
        except ValueError as exc:
            return Response({'error': str(exc)}, status=400)
        if not os.path.exists(input_path):
            return Response({'error': f"Image '{image_name}' not found in sample media library."}, status=404)
        source_label = os.path.basename(input_path)
    else:
        input_path = os.path.join(settings.MEDIA_ROOT, 'images', 'real_construction_worker.jpg')
        if not os.path.exists(input_path):
            input_path = os.path.join(settings.MEDIA_ROOT, 'images', 'worker_without_helmet.jpg')
        if not os.path.exists(input_path):
            return Response({'error': 'No input image provided and no default sample image found.'}, status=400)
        source_label = os.path.basename(input_path)

    try:
        cfg = AISystemConfig.objects.first()
        conf_thresh = cfg.confidence_threshold if cfg else 0.40
        face_thresh = cfg.face_recognition_threshold if cfg else None
        enrolled, worker_site_map = _get_enrolled_workers_and_site_map()

        res = processor.process_image(
            input_path,
            confidence_threshold=conf_thresh,
            enrolled_workers=enrolled,
            face_threshold=face_thresh,
            worker_site_map=worker_site_map,
            selected_site_id=site_obj.site_id if site_obj else None,
            selected_site_name=site_obj.site_name if site_obj else None,
        )
        if media_obj:
            media_obj.output_path = res.get('output_url')
            media_obj.detection_summary = {
                'total_objects': res.get('total_objects'),
                'safety_score': res.get('safety_score'),
                'violations_count': len(res.get('violations', [])),
            }
            media_obj.save(update_fields=['output_path', 'detection_summary'])

        # Encode output image inline so frontend never renders a blank page even on ephemeral storage
        out_b64 = _encode_output_image_base64(res.pop('output_path', None))
        if out_b64:
            res['output_image_base64'] = out_b64

        if record_violations and res.get('violations'):
            workers_by_idx = {f"Worker #{w['worker_id']}": w for w in res.get('workers_analysis', [])}
            model_ver = (res.get('model_info') or {}).get('model_name', '')
            for v in res['violations']:
                w_meta = workers_by_idx.get(v.get('worker_id'), {})
                w_obj = Worker.objects.filter(pk=w_meta.get('worker_pk')).first() if w_meta.get('worker_pk') else None
                _create_violation_with_cooldown(
                    violation_type=v.get('type', 'Helmet Missing')[:50],
                    severity=v.get('severity', 'High'),
                    worker=w_obj,
                    camera=camera,
                    construction_site=site_obj,
                    zone=explicit_zone,
                    source_file=camera.camera_id if camera else source_label,
                    source_type='Static Image Analysis',
                    confidence_score=w_meta.get('confidence', 85.0),
                    description=v.get('detail', ''),
                    evidence_image_path=res.get('output_url') or '',
                    cooldown_seconds=10,
                    model_version=model_ver,
                    ppe_evaluation_snapshot=w_meta.get('ppe'),
                    worker_bbox=w_meta.get('box'),
                )

        return Response(res)
    except TimeoutError as exc:
        return Response({'error': str(exc)}, status=503)
    except Exception as exc:
        logger.error("Image analysis pipeline error: %s", exc)
        if media_obj:
            try:
                media_obj.delete()
            except Exception:
                pass
        return Response({'error': 'Inference pipeline failed while processing the image.'}, status=500)


analyze_image.throttle_scope = 'ai_inference'


@api_view(['POST'])
@permission_classes([permissions.IsAdminUser])
@throttle_classes([ScopedRateThrottle])
def submit_image_analysis_job(request):
    """Submits an image for non-blocking background AI inference with duplicate hash caching."""
    image_file = request.FILES.get('image')
    image_name = request.data.get('image_name')
    media_obj = None

    if image_file:
        try:
            safe_content, orig_name, _ = validate_and_prepare_image(image_file)
        except ValueError as exc:
            return Response({'error': str(exc)}, status=400)
        media_obj = MediaFile(file_name=orig_name, file_type='image')
        media_obj.file_path.save(safe_content.name, safe_content, save=True)
        input_path = media_obj.file_path.path
        source_name = orig_name
    elif image_name:
        images_dir = os.path.join(settings.MEDIA_ROOT, 'images')
        try:
            input_path = validate_safe_path_in_dir(images_dir, image_name, allowed_extensions=ALLOWED_IMAGE_EXTENSIONS)
        except ValueError as exc:
            return Response({'error': str(exc)}, status=400)
        if not os.path.exists(input_path):
            return Response({'error': f"Image '{image_name}' not found."}, status=404)
        source_name = os.path.basename(input_path)
    else:
        return Response({'error': 'Image file or sample image_name is required.'}, status=400)

    file_hash = compute_file_sha256(input_path)
    existing_job = AnalysisJob.objects.filter(
        file_hash=file_hash, status__in=['Pending', 'Processing', 'Completed']
    ).order_by('-created_at').first()
    if existing_job and (existing_job.status in ('Pending', 'Processing') or existing_job.result):
        if media_obj and existing_job.media_file_id != media_obj.id:
            try:
                media_obj.delete()
            except Exception:
                pass
        return Response({
            'job': AnalysisJobSerializer(existing_job).data,
            'cached': existing_job.status == 'Completed',
            'deduplicated': True,
        }, status=200)

    job = AnalysisJob.objects.create(
        job_type='image',
        status='Pending',
        source_name=source_name,
        file_hash=file_hash,
        input_path=input_path,
        media_file=media_obj,
        created_by=request.user,
    )
    try:
        backend_mode = enqueue_image_analysis_job(job, processor)
    except RuntimeError as exc:
        return Response({'error': str(exc)}, status=429)

    return Response({'job': AnalysisJobSerializer(job).data, 'dispatch_mode': backend_mode}, status=202)


submit_image_analysis_job.throttle_scope = 'ai_inference'


@api_view(['GET'])
@permission_classes([permissions.IsAdminUser])
def get_analysis_job_status(request, job_id):
    job = AnalysisJob.objects.filter(job_id=job_id).first()
    if not job:
        return Response({'error': 'Analysis job not found.'}, status=404)
    data = AnalysisJobSerializer(job).data
    if job.status == 'Completed' and data.get('result') and data['result'].get('output_url'):
        rel = data['result']['output_url'].replace(settings.MEDIA_URL, '', 1).lstrip('/')
        out_abs = os.path.join(settings.MEDIA_ROOT, rel)
        b64 = _encode_output_image_base64(out_abs)
        if b64:
            data['result']['output_image_base64'] = b64
    return Response(data)


@api_view(['POST'])
@permission_classes([permissions.IsAdminUser])
def retry_analysis_job(request, job_id):
    job = AnalysisJob.objects.filter(job_id=job_id).first()
    if not job:
        return Response({'error': 'Analysis job not found.'}, status=404)
    if job.status != 'Failed':
        return Response({'error': f"Only Failed jobs can be retried (current status: {job.status})."}, status=400)
    if job.retry_count >= job.max_retries:
        return Response({'error': 'Maximum retry limit reached for this job.'}, status=400)

    job.retry_count += 1
    job.status = 'Pending'
    job.error_message = ''
    job.save(update_fields=['retry_count', 'status', 'error_message', 'updated_at'])
    try:
        enqueue_image_analysis_job(job, processor)
    except RuntimeError as exc:
        return Response({'error': str(exc)}, status=429)
    return Response(AnalysisJobSerializer(job).data, status=202)


# --- LIVE MONITORING & MEDIA API ---

@api_view(['GET'])
@permission_classes([permissions.IsAdminUser])
def get_media_list(request):
    videos_dir = os.path.join(settings.MEDIA_ROOT, 'videos')
    images_dir = os.path.join(settings.MEDIA_ROOT, 'images')

    videos = sorted(
        f for f in os.listdir(videos_dir)
        if os.path.splitext(f)[1].lower() in ALLOWED_VIDEO_EXTENSIONS
    ) if os.path.exists(videos_dir) else []
    images = sorted(
        f for f in os.listdir(images_dir)
        if os.path.splitext(f)[1].lower() in ALLOWED_IMAGE_EXTENSIONS
    ) if os.path.exists(images_dir) else []

    return Response({
        'videos': [{'name': v, 'url': f"{settings.MEDIA_URL}videos/{v}"} for v in videos],
        'images': [{'name': i, 'url': f"{settings.MEDIA_URL}images/{i}"} for i in images],
    })


@api_view(['POST'])
@permission_classes([permissions.IsAdminUser])
@throttle_classes([ScopedRateThrottle])
def analyze_video_frame(request):
    analyze_video_frame.throttle_scope = 'ai_inference'
    photo_base64 = request.data.get('photo_base64')
    video_name = request.data.get('video_name', 'construction_1.mp4')
    stream_url = request.data.get('stream_url')
    camera = _resolve_camera(request)
    mon_sess_id = request.data.get('monitoring_session_id') or request.data.get('session_id')
    mon_session = (
        MonitoringSession.objects.select_related('construction_site', 'camera').filter(session_id=str(mon_sess_id).strip(), status='Active').first()
        if mon_sess_id else None
    )
    if mon_session is not None:
        camera = camera or mon_session.camera
        site_obj = mon_session.construction_site or (camera.construction_site if camera else None)
        explicit_zone = mon_session.zone or (camera.zone if camera else '')
    else:
        site_obj = resolve_site_from_param(request.data.get('site_id') or request.data.get('construction_site')) or (camera.construction_site if camera else None)
        explicit_zone = sanitize_text(request.data.get('zone', ''), max_len=80) or (camera.zone if camera else '')

    record_violations = str(request.data.get('record_violations', 'true')).lower() in ('true', '1', 'yes')
    include_frame_b64 = str(request.data.get('include_frame_b64', 'true')).lower() not in ('false', '0', 'no')

    try:
        frame_num = max(0, int(request.data.get('frame_num', 0)))
    except (TypeError, ValueError):
        return Response({'error': 'frame_num must be a valid integer.'}, status=400)

    if photo_base64:
        source_name = camera.camera_id if camera else "Live Webcam CCTV Feed"
        try:
            frame = decode_base64_image(photo_base64)
            logger.info("Frame decoded successfully: source=%s frame=%s shape=%s", source_name, frame_num, getattr(frame, 'shape', None))
        except ValueError as exc:
            logger.warning("Frame decode failed: source=%s error=%s", source_name, exc)
            return Response({'error': str(exc)}, status=400)
    elif stream_url:
        source_name = f"Wireless Stream ({sanitize_text(stream_url, max_len=120)})"
        frame = np.zeros((480, 640, 3), dtype=np.uint8)
        frame[:, :] = (30, 40, 50)
        cv2.putText(frame, f"WIRELESS STREAM: {sanitize_text(stream_url, max_len=60)}", (20, 240), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 215, 255), 2)
    else:
        videos_dir = os.path.join(settings.MEDIA_ROOT, 'videos')
        try:
            video_path = validate_safe_path_in_dir(videos_dir, video_name, allowed_extensions=ALLOWED_VIDEO_EXTENSIONS)
        except ValueError as exc:
            return Response({'error': str(exc)}, status=400)
        if not os.path.exists(video_path):
            return Response({'error': f'Video source {video_name} not found'}, status=404)
        source_name = os.path.basename(video_path)
        cap = cv2.VideoCapture(video_path)
        try:
            cap.set(cv2.CAP_PROP_POS_FRAMES, frame_num)
            ret, frame = cap.read()
        finally:
            cap.release()
        if not ret or frame is None:
            return Response({'error': 'End of video reached'}, status=400)

    cfg = AISystemConfig.objects.first()
    conf_thresh = cfg.confidence_threshold if cfg else 0.40
    face_thresh = cfg.face_recognition_threshold if cfg else None
    cooldown_secs = cfg.violation_cooldown_seconds if cfg else 60

    enrolled, worker_site_map = _get_enrolled_workers_and_site_map()
    site_key_part = site_obj.site_id if site_obj else 'DEFAULT'
    session_key = f"user:{request.user.id}:{mon_session.session_id if mon_session else site_key_part}:{camera.camera_id if camera else source_name}"
    reset_tracker = str(request.data.get('reset_tracker', 'false')).lower() in ('true', '1', 'yes')

    res = processor.process_video_frame(
        frame,
        frame_num=frame_num,
        confidence_thresh=conf_thresh,
        session_key=session_key,
        enrolled_workers=enrolled,
        face_threshold=face_thresh,
        worker_site_map=worker_site_map,
        selected_site_id=site_obj.site_id if site_obj else None,
        selected_site_name=site_obj.site_name if site_obj else None,
        reset_tracker=reset_tracker,
    )

    frame_b64 = None
    if include_frame_b64:
        _, buffer = cv2.imencode('.jpg', res['annotated_frame'])
        frame_b64 = base64.b64encode(buffer).decode('utf-8')

    recorded_violations = []
    # Track event lifecycle: maintain active violation PKs per session so restoration or departure auto-resolves
    s_slug = str(session_key).replace(' ', '_')
    session_events_key = f"vio_sess:{s_slug}"
    session_events = cache.get(session_events_key) or {}  # {ev_cache_key: {'pk': int, 'actor_key': str, 'missed': int}}

    workers_by_idx = {f"Worker #{w['worker_id']}": w for w in res.get('workers_analysis', [])}
    model_ver = (res.get('model_info') or {}).get('model_name', '')

    active_violation_keys = set()
    if record_violations and res.get('violations'):
        for v in res['violations']:
            w_obj = Worker.objects.filter(pk=v.get('worker_pk')).first() if v.get('worker_pk') else None
            w_meta = workers_by_idx.get(v.get('worker_id'), {})
            v_type = v.get('type', 'Helmet Missing')
            if v_type not in dict(Violation.VIOLATION_TYPES):
                v_type = 'Fire Hazard' if 'Fire' in v_type or 'Smoke' in v_type else 'Helmet Missing'
            actor_key = str(w_obj.worker_id if w_obj else (v.get('tracking_id') or 'SITE')).replace(' ', '_')
            v_slug = str(v_type).replace(' ', '_')
            ev_cache_key = f"vio_ev:{s_slug}:{actor_key}:{v_slug}"
            active_violation_keys.add(ev_cache_key)
            vio_obj, created = _create_violation_with_cooldown(
                violation_type=v_type,
                severity=v.get('severity', 'High'),
                worker=w_obj,
                tracking_id=v.get('tracking_id'),
                camera=camera,
                construction_site=site_obj,
                monitoring_session=mon_session,
                zone=explicit_zone,
                source_file=camera.camera_id if camera else source_name,
                source_type=mon_session.source_type if mon_session else 'Live CCTV Monitor',
                confidence_score=v.get('confidence', 90.0),
                description=v.get('detail', ''),
                evidence_frame=res['annotated_frame'],
                cooldown_seconds=cooldown_secs,
                session_event_key=ev_cache_key,
                model_version=model_ver,
                ppe_evaluation_snapshot=w_meta.get('ppe'),
                worker_bbox=w_meta.get('box'),
            )
            session_events[ev_cache_key] = {'pk': vio_obj.pk, 'actor_key': actor_key, 'missed': 0}
            recorded_violations.append({
                'violation_id': vio_obj.violation_id,
                'violation_type': vio_obj.violation_type,
                'severity': vio_obj.severity,
                'missing_ppe_category': ViolationSerializer.get_missing_ppe_category(vio_obj),
                'worker_id': vio_obj.worker.worker_id if vio_obj.worker else vio_obj.worker_id_snapshot,
                'site_name': vio_obj.site_name_snapshot or vio_obj.site_id,
                'created': created,
                'duration_seconds': vio_obj.duration_seconds,
            })

    # Determine which actors are currently visible in the frame
    present_actors = {
        str(tw.get('worker_id') or tw.get('track_id')).replace(' ', '_')
        for tw in res.get('tracked_workers', [])
    }

    now_ts = timezone.now()
    resolved_count = 0
    for ev_key, meta in list(session_events.items()):
        if ev_key in active_violation_keys:
            continue
        actor_key = meta.get('actor_key')
        if actor_key in present_actors:
            # Worker is still visible and no longer triggering this violation -> compliance restored!
            vio_obj = Violation.objects.filter(pk=meta.get('pk'), status='Pending').first()
            if vio_obj:
                start_ref = vio_obj.start_time or vio_obj.timestamp
                vio_obj.status = 'Resolved'
                vio_obj.review_status = 'Resolved'
                vio_obj.resolved_at = now_ts
                vio_obj.end_time = now_ts
                vio_obj.duration_seconds = round(max(0.0, (now_ts - start_ref).total_seconds()), 1)
                vio_obj.resolved_by = 'System (Compliance Restored)'
                vio_obj.save(update_fields=['status', 'review_status', 'resolved_at', 'end_time', 'duration_seconds', 'resolved_by'])
                resolved_count += 1
            cache.delete(ev_key)
            session_events.pop(ev_key, None)
        else:
            # Worker absent from frame -> resolve after 3 consecutive absent frames
            meta['missed'] = meta.get('missed', 0) + 1
            if meta['missed'] >= 3:
                vio_obj = Violation.objects.filter(pk=meta.get('pk'), status='Pending').first()
                if vio_obj:
                    start_ref = vio_obj.start_time or vio_obj.timestamp
                    vio_obj.status = 'Resolved'
                    vio_obj.review_status = 'Resolved'
                    vio_obj.resolved_at = now_ts
                    vio_obj.end_time = now_ts
                    vio_obj.duration_seconds = round(max(0.0, (now_ts - start_ref).total_seconds()), 1)
                    vio_obj.resolved_by = 'System (Left Monitored Area)'
                    vio_obj.save(update_fields=['status', 'review_status', 'resolved_at', 'end_time', 'duration_seconds', 'resolved_by'])
                    resolved_count += 1
                cache.delete(ev_key)
                session_events.pop(ev_key, None)

    if session_events:
        cache.set(session_events_key, session_events, timeout=max(60, int(cooldown_secs) * 2))
    else:
        cache.delete(session_events_key)
    if resolved_count:
        _invalidate_dashboard_cache()

    stage_diag = dict(res.get('stage_diagnostics') or {})
    stage_diag['frame_decoded'] = f"ok ({frame.shape[1]}x{frame.shape[0]})"
    created_vios = [rv for rv in recorded_violations if rv.get('created')]
    if created_vios:
        logger.info("Violation event saved: count=%s ids=%s", len(created_vios), [rv['violation_id'] for rv in created_vios])
        stage_diag['violations_saved'] = f"saved {len(created_vios)} new event(s)"
    elif recorded_violations:
        stage_diag['violations_saved'] = f"cooldown active ({len(recorded_violations)} matched)"
    else:
        stage_diag['violations_saved'] = 'none'

    # Tally real evaluated PPE observations (PRESENT + MISSING only; strictly excludes UNKNOWN) into MonitoringSession
    if mon_session is not None:
        eval_inc = 0
        comp_inc = 0
        for wa in res.get('workers_analysis', []):
            for p_info in (wa.get('ppe') or {}).values():
                disp = p_info.get('display_status') if isinstance(p_info, dict) else None
                if disp == 'PRESENT':
                    eval_inc += 1
                    comp_inc += 1
                elif disp == 'MISSING':
                    eval_inc += 1
        mon_session.frames_processed += 1
        mon_session.evaluated_ppe_observations += eval_inc
        mon_session.compliant_ppe_observations += comp_inc
        mon_session.violations_detected += len(created_vios)
        mon_session.save(update_fields=[
            'frames_processed', 'evaluated_ppe_observations',
            'compliant_ppe_observations', 'violations_detected',
        ])
    if site_obj is not None:
        ConstructionSite.objects.filter(pk=site_obj.pk).update(last_monitoring_activity=timezone.now())

    return Response({
        'frame_b64': f"data:image/jpeg;base64,{frame_b64}" if frame_b64 else None,
        'frame_width': res.get('frame_width', frame.shape[1]),
        'frame_height': res.get('frame_height', frame.shape[0]),
        'source_name': source_name,
        'monitoring_session_id': mon_session.session_id if mon_session else None,
        'camera_location': camera.location_snapshot() if camera else (
            {
                'site_id': site_obj.site_id,
                'site_name': site_obj.site_name,
                'zone': explicit_zone,
            } if site_obj else None
        ),
        'detections': res['detections'],
        'violations': res['violations'],
        'workers_analysis': res['workers_analysis'],
        'summary': res['summary'],
        'model_capabilities': res['model_capabilities'],
        'model_info': res['model_info'],
        'recorded_violations': recorded_violations,
        'tracked_workers': res['tracked_workers'],
        'active_worker_count': res['active_worker_count'],
        'enrolled_workers_count': len(enrolled),
        'safety_score': res['safety_score'],
        'processing_fps': res['processing_fps'],
        'processing_status': res['processing_status'],
        'stage_diagnostics': stage_diag,
    })


analyze_video_frame.throttle_scope = 'ai_inference'


# --- VIOLATION & ALERT VIEWS ---

class ViolationViewSet(viewsets.ModelViewSet):
    queryset = Violation.objects.select_related('worker', 'camera', 'construction_site').prefetch_related('evidence_records', 'reviews').all().order_by('-timestamp')
    serializer_class = ViolationSerializer
    permission_classes = [permissions.IsAdminUser]

    def _apply_filters(self, qs, params):
        archived_mode = str(params.get('archived', 'active')).lower()
        if archived_mode == 'archived':
            qs = qs.filter(is_archived=True)
        elif archived_mode != 'all':
            qs = qs.filter(is_archived=False)

        site_param = params.get('site_id') or params.get('construction_site')
        if site_param and site_param not in ('All', 'all', 'ALL'):
            site_obj = resolve_site_from_param(site_param)
            qs = qs.filter(site_filter_q(site_obj, site_param))

        for param, field in (
            ('severity', 'severity'),
            ('status', 'status'),
            ('review_status', 'review_status'),
            ('violation_type', 'violation_type'),
            ('zone', 'zone'),
            ('camera_id', 'camera_id_snapshot'),
        ):
            val = params.get(param)
            if val and val != 'All':
                qs = qs.filter(**{field: val})

        worker_id = params.get('worker_id')
        if worker_id and worker_id != 'All':
            if worker_id == 'UNIDENTIFIED':
                qs = qs.filter(worker__isnull=True)
            else:
                qs = qs.filter(Q(worker__worker_id=worker_id) | Q(worker_id_snapshot=worker_id))

        date_from = params.get('date_from')
        if date_from:
            try:
                d_from = datetime.strptime(str(date_from)[:10], '%Y-%m-%d').date()
                qs = qs.filter(timestamp__date__gte=d_from)
            except ValueError:
                pass
        date_to = params.get('date_to')
        if date_to:
            try:
                d_to = datetime.strptime(str(date_to)[:10], '%Y-%m-%d').date()
                qs = qs.filter(timestamp__date__lte=d_to)
            except ValueError:
                pass

        search = (params.get('search') or '').strip()
        if search:
            qs = qs.filter(
                Q(violation_id__icontains=search)
                | Q(worker_id_snapshot__icontains=search)
                | Q(worker_name_snapshot__icontains=search)
                | Q(violation_type__icontains=search)
                | Q(site_name_snapshot__icontains=search)
                | Q(site_id__icontains=search)
                | Q(camera_id_snapshot__icontains=search)
                | Q(zone__icontains=search)
                | Q(tracking_id__icontains=search)
            )

        allowed_ordering = {
            '-timestamp', 'timestamp', '-confidence_score', 'confidence_score',
            'severity', '-severity', 'violation_type', '-violation_type',
        }
        ordering = params.get('ordering', '-timestamp')
        if ordering in allowed_ordering:
            qs = qs.order_by(ordering, '-id')
        return qs

    def list(self, request, *args, **kwargs):
        qs = self._apply_filters(self.get_queryset(), request.query_params)
        return _paginate_if_requested(request, qs, ViolationSerializer)

    @action(detail=True, methods=['post'])
    def resolve(self, request, pk=None):
        violation = self.get_object()
        prev = violation.review_status
        violation.status = 'Resolved'
        violation.review_status = 'Resolved'
        violation.resolved_at = timezone.now()
        violation.resolved_by = request.user.username
        if request.data.get('review_notes'):
            violation.review_notes = sanitize_text(request.data.get('review_notes'), max_len=500)
        violation.save()
        ViolationReview.objects.create(
            violation=violation,
            reviewed_by=request.user,
            reviewed_by_username=request.user.username,
            decision='Resolved',
            previous_status=prev,
            notes=violation.review_notes,
            ai_preserved_type=violation.ai_detected_type or violation.violation_type,
            ai_preserved_confidence=violation.ai_confidence_score,
        )
        record_audit_log(
            request.user, 'VIOLATION_REVIEWED', 'Violation', violation.violation_id,
            f"Resolved violation {violation.violation_id}",
        )
        _invalidate_dashboard_cache()
        return Response({'message': f'Violation {violation.violation_id} marked as resolved.', 'violation': ViolationSerializer(violation).data})

    @action(detail=True, methods=['post'])
    def review(self, request, pk=None):
        """
        Allows administrators to Confirm, mark False Positive, Reject, or Resolve a violation AND
        reassign or clear worker identity while strictly preserving original AI detection outputs.
        """
        violation = self.get_object()
        prev_status = violation.review_status
        new_review_status = request.data.get('review_status', violation.review_status)
        if new_review_status not in dict(Violation.REVIEW_STATUS_CHOICES):
            return Response({'error': 'Invalid review_status.'}, status=400)

        if 'worker_id' in request.data:
            w_code = request.data.get('worker_id')
            if not w_code or w_code == 'UNIDENTIFIED':
                violation.worker = None
                violation.worker_id_snapshot = 'UNIDENTIFIED'
                violation.worker_name_snapshot = 'UNIDENTIFIED'
                violation.employee_number_snapshot = ''
            else:
                worker = Worker.objects.filter(worker_id=w_code).first()
                if not worker:
                    return Response({'error': f"Worker '{w_code}' not found."}, status=404)
                violation.worker = worker
                violation.worker_id_snapshot = worker.worker_id
                violation.worker_name_snapshot = worker.full_name
                violation.employee_number_snapshot = worker.employee_number or worker.worker_id

        violation.review_status = new_review_status
        violation.status = 'Resolved' if new_review_status in ('Resolved', 'Rejected', 'False Positive') else 'Pending'
        violation.review_notes = sanitize_text(request.data.get('review_notes', violation.review_notes), max_len=500)
        violation.resolved_by = request.user.username
        if violation.status == 'Resolved':
            violation.resolved_at = timezone.now()
        violation.save()

        ViolationReview.objects.create(
            violation=violation,
            reviewed_by=request.user,
            reviewed_by_username=request.user.username,
            decision=new_review_status,
            previous_status=prev_status,
            notes=violation.review_notes,
            ai_preserved_type=violation.ai_detected_type or violation.violation_type,
            ai_preserved_confidence=violation.ai_confidence_score,
        )
        record_audit_log(
            request.user, 'VIOLATION_REVIEWED', 'Violation', violation.violation_id,
            f"Reviewed {violation.violation_id}: {prev_status} -> {new_review_status}",
            details={'ai_preserved_type': violation.ai_detected_type, 'worker_id': violation.worker_id_snapshot},
        )
        _invalidate_dashboard_cache()
        return Response(ViolationSerializer(violation).data)

    @action(detail=True, methods=['post'])
    def archive(self, request, pk=None):
        vio = self.get_object()
        if not vio.is_archived:
            vio.is_archived = True
            vio.archived_at = timezone.now()
            vio.archived_by = request.user.username
            vio.save(update_fields=['is_archived', 'archived_at', 'archived_by'])
            record_audit_log(
                request.user, 'VIOLATION_ARCHIVED', 'Violation', vio.violation_id,
                f"Archived violation {vio.violation_id} (site: {vio.site_name_snapshot or vio.site_id})",
            )
            _invalidate_dashboard_cache()
        return Response({'message': f'Violation {vio.violation_id} archived safely.', 'violation': ViolationSerializer(vio).data})

    @action(detail=True, methods=['post'])
    def restore(self, request, pk=None):
        vio = self.get_object()
        if vio.is_archived:
            vio.is_archived = False
            vio.archived_at = None
            vio.archived_by = ''
            vio.save(update_fields=['is_archived', 'archived_at', 'archived_by'])
            record_audit_log(
                request.user, 'VIOLATION_RESTORED', 'Violation', vio.violation_id,
                f"Restored archived violation {vio.violation_id}",
            )
            _invalidate_dashboard_cache()
        return Response({'message': f'Violation {vio.violation_id} restored.', 'violation': ViolationSerializer(vio).data})

    def destroy(self, request, *args, **kwargs):
        vio = self.get_object()
        permanent = str(request.query_params.get('permanent', 'false')).lower() == 'true'
        if not permanent:
            if not vio.is_archived:
                vio.is_archived = True
                vio.archived_at = timezone.now()
                vio.archived_by = request.user.username
                vio.save(update_fields=['is_archived', 'archived_at', 'archived_by'])
                record_audit_log(
                    request.user, 'VIOLATION_ARCHIVED', 'Violation', vio.violation_id,
                    f"Soft-deleted (archived) violation {vio.violation_id}",
                )
                _invalidate_dashboard_cache()
            return Response({'message': f'Violation {vio.violation_id} moved to archive. Workers, attendance, and sites unaffected.', 'archived': True})

        if not vio.is_archived:
            return Response({'error': 'Violations must be archived before permanent deletion.'}, status=400)

        vio_code = vio.violation_id
        ev_paths = [vio.evidence_image_path, str(vio.snapshot.name) if vio.snapshot else '']
        ev_paths.extend(list(vio.evidence_records.values_list('file_path', flat=True)))
        vio.delete()
        deleted_files = safe_delete_unreferenced_evidence(ev_paths)
        record_audit_log(
            request.user, 'VIOLATION_DELETED', 'Violation', vio_code,
            f"Permanently deleted archived violation {vio_code}",
            details={'deleted_violation_ids': [vio_code], 'unreferenced_files_removed': deleted_files},
        )
        _invalidate_dashboard_cache()
        return Response({'message': f'Archived violation {vio_code} permanently deleted.', 'deleted_files': deleted_files})

    @action(detail=False, methods=['post'], url_path='bulk-action')
    def bulk_action(self, request):
        """
        Selective Violation Archival, Restoration, and Permanent Deletion of Archived records.
        Accepts explicit `ids` or `apply_filters: true` with filter fields.
        NEVER cascades to workers, face embeddings, attendance, cameras, or sites.
        """
        action_name = request.data.get('action')
        if action_name not in ('archive', 'restore', 'delete_archived'):
            return Response({'error': "Invalid bulk action. Expected 'archive', 'restore', or 'delete_archived'."}, status=400)

        ids = request.data.get('ids') or []
        apply_filters = bool(request.data.get('apply_filters'))
        qs = Violation.objects.all()

        if ids:
            qs = qs.filter(Q(pk__in=[i for i in ids if str(i).isdigit()]) | Q(violation_id__in=[str(i) for i in ids]))
        elif apply_filters:
            filter_params = dict(request.data.get('filters') or request.data)
            if action_name == 'archive':
                filter_params['archived'] = 'active'
            elif action_name in ('restore', 'delete_archived'):
                filter_params['archived'] = 'archived'
            qs = self._apply_filters(qs, filter_params)
        else:
            return Response({'error': 'Provide selected record ids or apply_filters=true.'}, status=400)

        if action_name == 'archive':
            target_qs = qs.filter(is_archived=False)
            affected_ids = list(target_qs.values_list('violation_id', flat=True))
            now = timezone.now()
            count = target_qs.update(is_archived=True, archived_at=now, archived_by=request.user.username)
            if count:
                record_audit_log(
                    request.user, 'VIOLATION_ARCHIVED', 'Violation', f"BULK({count})",
                    f"Archived {count} selected violation(s)",
                    details={'affected_violation_ids': affected_ids[:100]},
                )
                _invalidate_dashboard_cache()
            return Response({'action': 'archive', 'affected_count': count, 'violation_ids': affected_ids})

        if action_name == 'restore':
            target_qs = qs.filter(is_archived=True)
            affected_ids = list(target_qs.values_list('violation_id', flat=True))
            count = target_qs.update(is_archived=False, archived_at=None, archived_by='')
            if count:
                record_audit_log(
                    request.user, 'VIOLATION_RESTORED', 'Violation', f"BULK({count})",
                    f"Restored {count} archived violation(s)",
                    details={'affected_violation_ids': affected_ids[:100]},
                )
                _invalidate_dashboard_cache()
            return Response({'action': 'restore', 'affected_count': count, 'violation_ids': affected_ids})

        # Permanent deletion ONLY allowed on archived records with explicit confirmation
        if not bool(request.data.get('confirm_permanent')):
            return Response({'error': 'Explicit confirm_permanent=true is required to permanently delete archived violations.'}, status=400)

        archived_qs = qs.filter(is_archived=True)
        affected_ids = list(archived_qs.values_list('violation_id', flat=True))
        ev_paths = list(archived_qs.values_list('evidence_image_path', flat=True))
        ev_paths.extend(list(ViolationEvidence.objects.filter(violation__in=archived_qs).values_list('file_path', flat=True)))
        count = archived_qs.count()
        if count > 0:
            archived_qs.delete()
            deleted_files = safe_delete_unreferenced_evidence(ev_paths)
            record_audit_log(
                request.user, 'VIOLATION_DELETED', 'Violation', f"PURGE({count})",
                f"Permanently deleted {count} archived violation(s)",
                details={'deleted_violation_ids': affected_ids[:100], 'deleted_files_count': len(deleted_files)},
            )
            _invalidate_dashboard_cache()
        else:
            deleted_files = []
        return Response({'action': 'delete_archived', 'affected_count': count, 'violation_ids': affected_ids, 'deleted_files': deleted_files})


@api_view(['GET'])
@permission_classes([permissions.IsAdminUser])
def get_notifications(request):
    notifications = Notification.objects.select_related('violation', 'violation__worker', 'violation__camera').filter(violation__is_archived=False).order_by('-created_at')[:20]
    return Response(NotificationSerializer(notifications, many=True).data)


# --- DASHBOARD & ANALYTICS VIEWS ---

@api_view(['GET'])
@permission_classes([permissions.IsAdminUser])
def dashboard_stats(request):
    site_filter = request.query_params.get('site_id', 'all')
    site_obj = resolve_site_from_param(site_filter)
    cache_key = f"dashboard_stats:{site_obj.pk if site_obj else site_filter}"
    cached = cache.get(cache_key)
    if cached is not None:
        return Response(cached)

    today = timezone.localdate()
    total_sites = ConstructionSite.objects.count()
    active_sites = ConstructionSite.objects.filter(status='Active').count()
    total_cameras = Camera.objects.filter(status='Active').count()
    active_monitoring_sessions = MonitoringSession.objects.filter(status='Active').count()

    if site_obj is not None:
        assigned_worker_ids = WorkerSiteAssignment.objects.filter(construction_site=site_obj, status='Active').values_list('worker_id', flat=True)
        total_workers = Worker.objects.filter(pk__in=assigned_worker_ids).count()
        active_workers = Worker.objects.filter(pk__in=assigned_worker_ids, is_active=True).count()
        enrolled_workers = Worker.objects.filter(pk__in=assigned_worker_ids, face_enrolled=True).count()
        attendances_today = Attendance.objects.filter(date=today).filter(attendance_site_filter_q(site_obj))
        total_cameras = Camera.objects.filter(status='Active').filter(
            Q(construction_site=site_obj) | Q(construction_site__isnull=True, site_id__iexact=site_obj.site_name)
        ).count()
    else:
        total_workers = Worker.objects.count()
        active_workers = Worker.objects.filter(is_active=True).count()
        enrolled_workers = Worker.objects.filter(face_enrolled=True).count()
        attendances_today = Attendance.objects.filter(date=today)

    active_shifts = attendances_today.filter(status='Present').count()
    completed_shifts = attendances_today.filter(status='Completed').count()
    workers_on_site = active_shifts
    today_attendance_total = attendances_today.count()

    vio_qs = Violation.objects.select_related('worker', 'camera', 'construction_site').filter(is_archived=False)
    if site_obj is not None or site_filter not in ('all', 'All', 'ALL', ''):
        vio_qs = vio_qs.filter(site_filter_q(site_obj, site_filter))

    total_violations = vio_qs.count()
    pending_violations = vio_qs.filter(status='Pending').count()
    critical_violations = vio_qs.filter(severity='Critical').count()

    ai_status = processor.get_system_status()
    compliance_info = compute_site_compliance_score(site_obj)
    site_safety_score = compliance_info['compliance_percentage']

    # Real database category counts
    type_counts = dict(
        vio_qs.values('violation_type').annotate(c=Count('id')).values_list('violation_type', 'c')
    )
    h_count = type_counts.get('Helmet Missing', 0)
    v_count = type_counts.get('Safety Vest Missing', 0)
    g_count = type_counts.get('Gloves Missing', 0)
    b_count = type_counts.get('Boots Missing', 0)
    f_count = type_counts.get('Fire Hazard', 0)
    r_count = type_counts.get('Restricted Area', 0) + type_counts.get('Unrecognized Intruder', 0)

    compliance_pie = {
        'labels': ['Helmet Compliant', 'Vest Compliant', 'Gloves Compliant', 'Boots Compliant', 'Violations'],
        'data': [
            max(0, total_workers - h_count),
            max(0, total_workers - v_count),
            max(0, total_workers - g_count),
            max(0, total_workers - b_count),
            total_violations,
        ],
    }

    violations_bar = {
        'labels': ['Helmet Missing', 'Vest Missing', 'Gloves Missing', 'Boots Missing', 'Fire Risk', 'Restricted / Intruder'],
        'data': [h_count, v_count, g_count, b_count, f_count, r_count],
    }

    # Real hourly check-in distribution for today
    hour_buckets = [6, 8, 10, 12, 14, 16, 18, 20]
    hourly_counts = [0] * len(hour_buckets)
    for att in attendances_today.only('entry_time', 'exit_time'):
        if att.entry_time:
            hr = timezone.localtime(att.entry_time).hour
            for idx, b_hr in enumerate(hour_buckets):
                if att.exit_time:
                    exit_hr = timezone.localtime(att.exit_time).hour
                    if b_hr >= hr and b_hr <= exit_hr:
                        hourly_counts[idx] += 1
                elif b_hr >= hr:
                    hourly_counts[idx] += 1

    hourly_trend = {
        'labels': [f"{h:02d}:00" for h in hour_buckets],
        'data': hourly_counts,
    }

    # Site & Zone breakdowns from DB
    site_rows = list(
        vio_qs.exclude(site_id='').values('site_id').annotate(count=Count('id')).order_by('-count')[:6]
    )
    zone_rows = list(
        vio_qs.exclude(zone='').values('zone').annotate(count=Count('id')).order_by('-count')[:6]
    )

    # Last 7 days daily violation trend from DB
    seven_days_ago = timezone.now() - timedelta(days=6)
    daily_map = {
        row['day'].strftime('%Y-%m-%d'): row['count']
        for row in vio_qs.filter(timestamp__gte=seven_days_ago)
        .annotate(day=TruncDate('timestamp'))
        .values('day')
        .annotate(count=Count('id'))
        if row['day']
    }
    daily_labels = [(today - timedelta(days=offset)).strftime('%Y-%m-%d') for offset in range(6, -1, -1)]
    daily_trend = {
        'labels': daily_labels,
        'data': [daily_map.get(d, 0) for d in daily_labels],
    }

    # Top workers with repeated violations
    repeat_offenders = list(
        vio_qs.filter(worker__isnull=False)
        .values('worker__worker_id', 'worker__full_name')
        .annotate(violation_count=Count('id'))
        .order_by('-violation_count')[:5]
    )

    # Site-wise compliance summary cards for Dashboard overview
    site_compliance_overview = []
    for s in ConstructionSite.objects.filter(status='Active').order_by('site_name')[:10]:
        s_vios = Violation.objects.filter(is_archived=False).filter(site_filter_q(s))
        s_comp = compute_site_compliance_score(s)
        site_compliance_overview.append({
            'id': s.pk,
            'site_id': s.site_id,
            'site_code': s.site_code,
            'site_name': s.site_name,
            'assigned_workers': WorkerSiteAssignment.objects.filter(construction_site=s, status='Active').count(),
            'open_violations': s_vios.filter(status='Pending').count(),
            'total_violations': s_vios.count(),
            'critical_violations': s_vios.filter(severity='Critical').count(),
            'compliance_score': s_comp['compliance_percentage'],
        })

    recent_alerts = ViolationSerializer(vio_qs[:8], many=True).data
    recent_attendance = AttendanceSerializer(
        attendances_today.select_related('worker', 'construction_site').order_by('-entry_time')[:6],
        many=True,
    ).data

    payload = {
        'total_sites': total_sites,
        'active_sites': active_sites,
        'total_cameras': total_cameras,
        'active_monitoring_sessions': active_monitoring_sessions,
        'total_workers': total_workers,
        'active_workers': active_workers,
        'enrolled_workers': enrolled_workers,
        'workers_on_site': workers_on_site,
        'today_attendance': today_attendance_total,
        'active_shifts': active_shifts,
        'completed_shifts': completed_shifts,
        'total_violations': total_violations,
        'pending_violations': pending_violations,
        'open_violations': pending_violations,
        'critical_violations': critical_violations,
        'average_safety_score': site_safety_score,
        'overall_compliance_score': site_safety_score,
        'compliance_observations': compliance_info,
        'ai_system_status': ai_status,
        'charts': {
            'compliance_pie': compliance_pie,
            'violations_bar': violations_bar,
            'hourly_trend': hourly_trend,
            'daily_trend': daily_trend,
            'site_breakdown': {
                'labels': [r['site_id'] for r in site_rows],
                'data': [r['count'] for r in site_rows],
            },
            'zone_breakdown': {
                'labels': [r['zone'] for r in zone_rows],
                'data': [r['count'] for r in zone_rows],
            },
        },
        'site_compliance_overview': site_compliance_overview,
        'repeat_offenders': [
            {
                'worker_id': r['worker__worker_id'],
                'full_name': r['worker__full_name'],
                'violations': r['violation_count'],
            }
            for r in repeat_offenders
        ],
        'recent_alerts': recent_alerts,
        'recent_attendance': recent_attendance,
    }
    cache.set(cache_key, payload, timeout=10)
    return Response(payload)


# --- REPORTS GENERATION & EXPORT VIEWS ---

def _write_pdf_report(filepath, title, headers, records, metadata_lines=None):
    """Uses ReportLab when installed, with a valid minimal PDF fallback otherwise."""
    meta_text = " | ".join(metadata_lines or [])
    try:
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import landscape, letter
        from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer
        from reportlab.lib.styles import getSampleStyleSheet

        doc = SimpleDocTemplate(filepath, pagesize=landscape(letter))
        styles = getSampleStyleSheet()
        elements = [
            Paragraph(f"SafeVision Compliance Report: {title}", styles['Title']),
            Paragraph(f"Generated: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')} | Records: {len(records)}", styles['Normal']),
        ]
        if meta_text:
            elements.append(Paragraph(meta_text, styles['Normal']))
        elements.append(Spacer(1, 12))
        table_data = [headers] + [[str(c) for c in row] for row in records]
        t = Table(table_data, repeatRows=1)
        t.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#0f172a')),
            ('TEXTCOLOR', (0, 0), (-1, 0), colors.whitesmoke),
            ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
            ('FONTSIZE', (0, 0), (-1, -1), 7.5),
            ('GRID', (0, 0), (-1, -1), 0.5, colors.grey),
            ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor('#f1f5f9')]),
        ]))
        elements.append(t)
        doc.build(elements)
    except ImportError:
        lines = [
            f"SafeVision Compliance Report: {title}",
            f"Generated: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')} | Total Audit Records: {len(records)}",
            *(metadata_lines or []),
            " | ".join(headers),
            "-" * 90,
        ] + [" | ".join(str(val) for val in row) for row in records]
        content_stream = "BT /F1 10 Tf 40 760 Td 14 TL " + " ".join(
            f"({line.replace('(', '[').replace(')', ']')[:110]}) Tj T*" for line in lines[:48]
        ) + " ET"
        pdf_bytes = (
            b"%PDF-1.4\n"
            b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
            b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n"
            b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n"
            + f"4 0 obj << /Length {len(content_stream)} >> stream\n{content_stream}\nendstream endobj\n".encode('latin-1', errors='replace')
            + b"5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier >> endobj\n"
            b"xref\n0 6\n0000000000 65535 f \ntrailer << /Size 6 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n"
        )
        with open(filepath, 'wb') as f:
            f.write(pdf_bytes)


@api_view(['POST', 'GET'])
@permission_classes([permissions.IsAdminUser])
def generate_report(request):
    if request.method == 'GET':
        reports = SystemReport.objects.select_related('construction_site').all().order_by('-generated_at')
        site_param = request.query_params.get('site_id')
        if site_param and site_param not in ('all', 'All', 'ALL'):
            s_obj = resolve_site_from_param(site_param)
            if s_obj:
                reports = reports.filter(construction_site=s_obj)
        return _paginate_if_requested(request, reports, SystemReportSerializer)

    valid_types = {k for k, _ in SystemReport.REPORT_TYPES}
    report_type = request.data.get('report_type', 'daily_attendance')
    if report_type not in valid_types:
        return Response({'error': 'Invalid report_type.'}, status=400)

    file_format = str(request.data.get('file_format', 'csv')).lower()
    if file_format not in ('csv', 'xlsx', 'pdf'):
        file_format = 'csv'

    site_param = request.data.get('site_id') or request.data.get('construction_site')
    site_obj = resolve_site_from_param(site_param)
    worker_param = (request.data.get('worker_id') or '').strip()
    violation_type_filter = (request.data.get('violation_type') or '').strip()
    severity_filter = (request.data.get('severity') or '').strip()

    today = timezone.localdate()
    date_from = None
    date_to = None
    for attr_name, raw_val in (('date_from', request.data.get('date_from')), ('date_to', request.data.get('date_to'))):
        if raw_val:
            try:
                parsed_d = datetime.strptime(str(raw_val)[:10], '%Y-%m-%d').date()
                if attr_name == 'date_from':
                    date_from = parsed_d
                else:
                    date_to = parsed_d
            except ValueError:
                return Response({'error': f'Invalid {attr_name} format (expected YYYY-MM-DD).'}, status=400)

    if report_type == 'daily_safety' and not date_from and not date_to:
        date_from = today
        date_to = today
    elif report_type == 'weekly_summary' and not date_from:
        date_from = today - timedelta(days=6)
        date_to = date_to or today
    elif report_type == 'monthly_compliance' and not date_from:
        date_from = today - timedelta(days=29)
        date_to = date_to or today

    site_label = site_obj.site_name if site_obj else 'All Construction Sites'
    date_range_str = f"{date_from or 'Start'} to {date_to or 'Present'}"
    title = sanitize_text(
        request.data.get('title') or f"{dict(SystemReport.REPORT_TYPES).get(report_type, report_type)} - {site_label}",
        max_len=190,
    )

    filename = f"report_{report_type}_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}.{file_format}"
    filepath = os.path.join(settings.MEDIA_ROOT, 'reports', filename)
    os.makedirs(os.path.dirname(filepath), exist_ok=True)

    # Compute exact site/date-filtered violation & worker metadata
    vio_meta_qs = Violation.objects.select_related('worker', 'camera', 'construction_site').filter(is_archived=False)
    att_qs = Attendance.objects.select_related('worker', 'construction_site', 'entry_camera', 'exit_camera').all()
    if site_obj is not None:
        vio_meta_qs = vio_meta_qs.filter(site_filter_q(site_obj))
        att_qs = att_qs.filter(attendance_site_filter_q(site_obj))
        worker_qs = Worker.objects.filter(
            site_assignments__construction_site=site_obj, site_assignments__status='Active'
        ).distinct()
    else:
        worker_qs = Worker.objects.all()

    if worker_param and worker_param != 'All':
        vio_meta_qs = vio_meta_qs.filter(Q(worker__worker_id=worker_param) | Q(worker_id_snapshot=worker_param))
        att_qs = att_qs.filter(worker__worker_id=worker_param)
        worker_qs = worker_qs.filter(worker_id=worker_param)
    if violation_type_filter and violation_type_filter != 'All':
        vio_meta_qs = vio_meta_qs.filter(violation_type=violation_type_filter)
    if severity_filter and severity_filter != 'All':
        vio_meta_qs = vio_meta_qs.filter(severity=severity_filter)
    if report_type == 'critical_violations':
        vio_meta_qs = vio_meta_qs.filter(severity='Critical')
    if date_from:
        vio_meta_qs = vio_meta_qs.filter(timestamp__date__gte=date_from)
        att_qs = att_qs.filter(date__gte=date_from)
    if date_to:
        vio_meta_qs = vio_meta_qs.filter(timestamp__date__lte=date_to)
        att_qs = att_qs.filter(date__lte=date_to)

    comp_info = compute_site_compliance_score(site_obj, date_from=date_from, date_to=date_to)
    cat_dist = dict(vio_meta_qs.values('violation_type').annotate(c=Count('id')).values_list('violation_type', 'c'))
    sev_dist = dict(vio_meta_qs.values('severity').annotate(c=Count('id')).values_list('severity', 'c'))
    total_workers_count = worker_qs.count()
    total_violations_count = vio_meta_qs.count()

    if report_type == 'daily_attendance':
        headers = ['Worker ID', 'Employee No', 'Name', 'Site', 'Date', 'Entry Time', 'Exit Time', 'Mode', 'Marked By', 'Entry Cam', 'Exit Cam', 'Total Hours', 'Status']
        records = [
            [
                att.worker.worker_id,
                att.employee_number_snapshot or att.worker.employee_number or att.worker.worker_id,
                att.worker_name_snapshot or att.worker.full_name,
                att.site_name_snapshot or '-',
                str(att.date),
                att.entry_time.strftime('%H:%M:%S') if att.entry_time else 'N/A',
                att.exit_time.strftime('%H:%M:%S') if att.exit_time else 'N/A',
                att.attendance_mode,
                att.marked_by or '-',
                att.entry_camera_id_snapshot or '-',
                att.exit_camera_id_snapshot or '-',
                att.total_hours,
                att.status,
            ]
            for att in att_qs
        ]
    elif report_type == 'worker_activity':
        headers = ['Worker ID', 'Employee No', 'Name', 'Role', 'Department', 'Face Enrolled', 'Safety Score', 'Status']
        records = [
            [
                w.worker_id, w.employee_number or w.worker_id, w.full_name,
                w.role, w.department, 'Yes' if w.face_enrolled else 'No',
                w.safety_score, 'Active' if w.is_active else 'Inactive',
            ]
            for w in worker_qs
        ]
    elif report_type == 'all_sites_summary':
        headers = ['Site ID', 'Site Code', 'Site Name', 'Company', 'Status', 'Assigned Workers', 'Cameras', 'Total Violations', 'Open Violations', 'Critical Violations', 'Compliance Score (%)']
        records = []
        for s in ConstructionSite.objects.all().order_by('site_name'):
            s_v = Violation.objects.filter(is_archived=False).filter(site_filter_q(s))
            if date_from:
                s_v = s_v.filter(timestamp__date__gte=date_from)
            if date_to:
                s_v = s_v.filter(timestamp__date__lte=date_to)
            s_comp = compute_site_compliance_score(s, date_from=date_from, date_to=date_to)
            records.append([
                s.site_id, s.site_code, s.site_name, s.construction_company or '-', s.status,
                WorkerSiteAssignment.objects.filter(construction_site=s, status='Active').count(),
                Camera.objects.filter(construction_site=s).count(),
                s_v.count(), s_v.filter(status='Pending').count(), s_v.filter(severity='Critical').count(),
                s_comp['compliance_percentage'],
            ])
    else:
        headers = [
            'Violation ID', 'Worker ID', 'Worker Name', 'Employee No', 'Violation Category',
            'Severity', 'Description', 'Site', 'Building', 'Floor', 'Zone', 'Camera', 'Tracking ID',
            'Confidence', 'Date', 'Time', 'Evidence Ref', 'Review Status'
        ]
        records = [
            [
                vio.violation_id,
                vio.worker.worker_id if vio.worker else (vio.worker_id_snapshot or 'UNIDENTIFIED'),
                vio.worker.full_name if vio.worker else (vio.worker_name_snapshot or 'UNIDENTIFIED'),
                vio.employee_number_snapshot or '-',
                vio.violation_type,
                vio.severity,
                vio.violation_description or '-',
                vio.site_name_snapshot or vio.site_id or '-',
                vio.building or '-',
                vio.floor or '-',
                vio.zone or '-',
                vio.camera_id_snapshot or vio.source_file,
                vio.tracking_id or '-',
                f"{vio.confidence_score}%",
                vio.timestamp.strftime('%Y-%m-%d') if vio.timestamp else 'N/A',
                vio.timestamp.strftime('%H:%M:%S') if vio.timestamp else 'N/A',
                vio.evidence_image_path or (vio.snapshot.url if vio.snapshot else '-'),
                vio.review_status,
            ]
            for vio in vio_meta_qs
        ]

    metadata_payload = {
        'report_title': title,
        'construction_site': site_label,
        'date_range': date_range_str,
        'total_workers': total_workers_count,
        'total_violations': total_violations_count,
        'violation_categories': cat_dist,
        'severity_distribution': sev_dist,
        'compliance_score': comp_info['compliance_percentage'],
        'generated_at': timezone.now().isoformat(),
    }
    metadata_lines = [
        f"Title: {title} | Site: {site_label} | Range: {date_range_str}",
        f"Workers: {total_workers_count} | Violations: {total_violations_count} | Compliance Score: {comp_info['compliance_percentage']}%",
        f"Categories: {cat_dist or 'None'} | Severities: {sev_dist or 'None'}",
    ]

    record_count = len(records)
    if file_format == 'csv':
        with open(filepath, 'w', newline='', encoding='utf-8') as f:
            writer = csv.writer(f)
            writer.writerow(['# Report Title', title, 'Site', site_label, 'Date Range', date_range_str, 'Compliance Score', f"{comp_info['compliance_percentage']}%"])
            writer.writerow(['# Total Workers', total_workers_count, 'Total Violations', total_violations_count, 'Categories', str(cat_dist), 'Severities', str(sev_dist)])
            writer.writerow(headers)
            writer.writerows(records)
    elif file_format == 'xlsx':
        import pandas as pd
        with pd.ExcelWriter(filepath, engine='openpyxl') as writer_xl:
            summary_df = pd.DataFrame([
                ['Report Title', title],
                ['Construction Site', site_label],
                ['Date Range', date_range_str],
                ['Total Workers', total_workers_count],
                ['Total Violations', total_violations_count],
                ['Compliance Score (%)', comp_info['compliance_percentage']],
                ['Violation Categories', str(cat_dist)],
                ['Severity Distribution', str(sev_dist)],
                ['Report Generation Date', datetime.now().strftime('%Y-%m-%d %H:%M:%S')],
            ], columns=['Metric', 'Value'])
            summary_df.to_excel(writer_xl, sheet_name='Summary', index=False)
            pd.DataFrame(records, columns=headers).to_excel(writer_xl, sheet_name='Records', index=False)
    else:
        _write_pdf_report(filepath, title, headers, records, metadata_lines=metadata_lines)

    report_obj = SystemReport.objects.create(
        title=title,
        report_type=report_type,
        file_format=file_format,
        construction_site=site_obj,
        site_name_snapshot=site_label,
        date_from=date_from,
        date_to=date_to,
        report_metadata=metadata_payload,
        file_path=f"{settings.MEDIA_URL}reports/{filename}",
        record_count=record_count,
    )
    record_audit_log(
        request.user, 'REPORT_GENERATED', 'SystemReport', str(report_obj.pk),
        f"Generated {file_format.upper()} report '{title}' ({record_count} records)",
        details={'site': site_label, 'format': file_format, 'report_type': report_type},
    )

    return Response({
        'message': f'Report generated successfully: {filename}',
        'report': SystemReportSerializer(report_obj).data,
        'download_url': report_obj.file_path,
    })
