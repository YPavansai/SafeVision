from rest_framework import serializers
from django.contrib.auth.models import User
from .models import (
    AdminAuditLog,
    AISystemConfig,
    AnalysisJob,
    Attendance,
    Camera,
    ConstructionSite,
    MediaFile,
    MonitoringSession,
    Notification,
    PPESeverityRule,
    Shift,
    SystemReport,
    Violation,
    ViolationEvidence,
    ViolationReview,
    Worker,
    WorkerFace,
    WorkerSiteAssignment,
)
from .security import sanitize_text


class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ['id', 'username', 'email', 'first_name', 'last_name', 'is_staff']
        read_only_fields = ['id', 'username', 'is_staff']


class ConstructionSiteSerializer(serializers.ModelSerializer):
    total_assigned_workers = serializers.SerializerMethodField()
    total_cameras = serializers.SerializerMethodField()
    total_violations = serializers.SerializerMethodField()
    open_violations = serializers.SerializerMethodField()
    critical_violations = serializers.SerializerMethodField()
    compliance_score = serializers.SerializerMethodField()

    class Meta:
        model = ConstructionSite
        fields = [
            'id', 'site_id', 'site_name', 'site_code', 'construction_company',
            'project_name', 'address', 'city', 'state', 'description',
            'start_date', 'status', 'last_monitoring_activity',
            'created_at', 'updated_at',
            'total_assigned_workers', 'total_cameras', 'total_violations',
            'open_violations', 'critical_violations', 'compliance_score',
        ]
        read_only_fields = ['created_at', 'updated_at', 'last_monitoring_activity']
        extra_kwargs = {
            'site_id': {'required': False, 'allow_blank': True},
            'site_code': {'required': False, 'allow_blank': True},
        }

    def _get_stats_map(self):
        return self.context.get('site_stats_map') or {}

    def _stats_for(self, obj):
        stats_map = self._get_stats_map()
        if obj.pk in stats_map:
            return stats_map[obj.pk]
        from .services import compute_site_compliance_score, site_filter_q
        base_vio = Violation.objects.filter(is_archived=False).filter(site_filter_q(obj))
        comp = compute_site_compliance_score(obj)
        return {
            'total_assigned_workers': obj.worker_assignments.filter(status='Active').count(),
            'total_cameras': obj.cameras.count(),
            'total_violations': base_vio.count(),
            'open_violations': base_vio.filter(status='Pending').count(),
            'critical_violations': base_vio.filter(severity='Critical').count(),
            'compliance_score': comp['compliance_percentage'],
        }

    def get_total_assigned_workers(self, obj):
        return self._stats_for(obj)['total_assigned_workers']

    def get_total_cameras(self, obj):
        return self._stats_for(obj)['total_cameras']

    def get_total_violations(self, obj):
        return self._stats_for(obj)['total_violations']

    def get_open_violations(self, obj):
        return self._stats_for(obj)['open_violations']

    def get_critical_violations(self, obj):
        return self._stats_for(obj)['critical_violations']

    def get_compliance_score(self, obj):
        return self._stats_for(obj)['compliance_score']

    def validate(self, attrs):
        for field in ('site_name', 'site_code', 'construction_company', 'project_name', 'city', 'state'):
            if field in attrs and isinstance(attrs[field], str):
                attrs[field] = sanitize_text(attrs[field], max_len=150)
        for field in ('address', 'description'):
            if field in attrs and isinstance(attrs[field], str):
                attrs[field] = sanitize_text(attrs[field], max_len=600)
        return attrs


class CameraSerializer(serializers.ModelSerializer):
    site_name = serializers.SerializerMethodField()
    site_code = serializers.SerializerMethodField()

    class Meta:
        model = Camera
        fields = [
            'id', 'camera_id', 'camera_name', 'construction_site', 'site_id',
            'site_name', 'site_code', 'building', 'floor', 'zone',
            'monitoring_area', 'camera_type', 'purpose', 'status',
            'stream_url', 'created_at', 'updated_at',
        ]

    def get_site_name(self, obj):
        return obj.construction_site.site_name if obj.construction_site else obj.site_id

    def get_site_code(self, obj):
        return obj.construction_site.site_code if obj.construction_site else ''

    def validate(self, attrs):
        for field in ('camera_id', 'camera_name', 'site_id', 'building', 'floor', 'zone', 'monitoring_area'):
            if field in attrs and isinstance(attrs[field], str):
                attrs[field] = sanitize_text(attrs[field], max_len=150)
        return attrs


class WorkerFaceSerializer(serializers.ModelSerializer):
    # Never expose biometric embedding_vector over API responses
    class Meta:
        model = WorkerFace
        fields = ['id', 'quality_score', 'lighting_status', 'angle_label', 'is_aligned', 'registered_at']


class WorkerSummarySerializer(serializers.ModelSerializer):
    """Lightweight worker view embedded in attendance/violation rows (no biometric data)."""
    class Meta:
        model = Worker
        fields = ['id', 'worker_id', 'employee_number', 'full_name', 'role', 'department', 'safety_score', 'is_active']


class WorkerSiteAssignmentSerializer(serializers.ModelSerializer):
    worker_detail = WorkerSummarySerializer(source='worker', read_only=True)
    site_name = serializers.CharField(source='construction_site.site_name', read_only=True)
    site_code = serializers.CharField(source='construction_site.site_code', read_only=True)
    site_id_code = serializers.CharField(source='construction_site.site_id', read_only=True)

    class Meta:
        model = WorkerSiteAssignment
        fields = [
            'id', 'worker', 'worker_detail', 'construction_site',
            'site_id_code', 'site_name', 'site_code',
            'assigned_role', 'start_date', 'end_date', 'status',
            'notes', 'assigned_by', 'created_at',
        ]
        read_only_fields = ['created_at', 'assigned_by']


class WorkerSerializer(serializers.ModelSerializer):
    registered_faces = WorkerFaceSerializer(many=True, read_only=True)
    enrolled_faces_count = serializers.SerializerMethodField()
    current_site_assignment = serializers.SerializerMethodField()
    biometric_health = serializers.SerializerMethodField()

    class Meta:
        model = Worker
        fields = [
            'id', 'worker_id', 'employee_number', 'full_name', 'phone_number', 'role',
            'department', 'photo', 'joining_date', 'face_enrolled',
            'enrolled_faces_count', 'biometric_health', 'safety_score', 'is_active',
            'current_site_assignment',
            'created_at', 'updated_at', 'registered_faces',
        ]
        # Never expose raw face_encoding over REST API responses
        read_only_fields = ['face_enrolled', 'created_at', 'updated_at']

    def get_biometric_health(self, obj):
        from .cv.face_recognizer import ArcFaceRecognizer
        enc = getattr(obj, 'face_encoding', None)
        prefetched = getattr(obj, '_prefetched_objects_cache', {})
        faces_iter = prefetched['registered_faces'] if 'registered_faces' in prefetched else obj.registered_faces.all()
        valid_face_rows = any(
            isinstance(getattr(f, 'embedding_vector', None), list)
            and len(f.embedding_vector) == ArcFaceRecognizer.EMBEDDING_DIM
            for f in faces_iter
        )
        valid_centroid = isinstance(enc, list) and len(enc) == ArcFaceRecognizer.EMBEDDING_DIM
        if not valid_centroid and not valid_face_rows:
            if enc or list(faces_iter):
                return 'invalid_dimension'
            return 'missing'
        if not obj.is_active:
            return 'inactive'
        return 'valid'

    def get_enrolled_faces_count(self, obj):
        if hasattr(obj, '_prefetched_objects_cache') and 'registered_faces' in obj._prefetched_objects_cache:
            return len(obj._prefetched_objects_cache['registered_faces'])
        count = obj.registered_faces.count()
        if count == 0 and obj.face_enrolled:
            return 1
        return count

    def get_current_site_assignment(self, obj):
        if hasattr(obj, '_prefetched_objects_cache') and 'site_assignments' in obj._prefetched_objects_cache:
            active = next((a for a in obj._prefetched_objects_cache['site_assignments'] if a.status == 'Active'), None)
        else:
            active = obj.site_assignments.select_related('construction_site').filter(status='Active').first()
        if not active:
            return None
        return {
            'assignment_id': active.id,
            'construction_site': active.construction_site_id,
            'site_pk': active.construction_site_id,
            'site_id': active.construction_site.site_id,
            'site_code': active.construction_site.site_code,
            'site_name': active.construction_site.site_name,
            'assigned_role': active.assigned_role,
            'start_date': str(active.start_date),
            'status': active.status,
        }

    def validate_full_name(self, value):
        return sanitize_text(value, max_len=150)

    def validate_worker_id(self, value):
        return sanitize_text(value, max_len=50)

    def validate_phone_number(self, value):
        cleaned = sanitize_text(value, max_len=20)
        digits = ''.join(ch for ch in cleaned if ch.isdigit())
        if len(digits) < 7:
            raise serializers.ValidationError("Phone number must contain at least 7 digits.")
        return cleaned

    def validate(self, attrs):
        # DRF's BooleanField turns omitted HTML/FormData checkbox keys into False on QueryDict.
        # Preserve default is_active=True on creation when caller omitted is_active,
        # and avoid accidentally deactivating on partial multipart updates.
        if self.instance is None:
            if 'is_active' not in self.initial_data:
                attrs['is_active'] = True
        elif self.partial and 'is_active' not in self.initial_data:
            attrs.pop('is_active', None)
        return super().validate(attrs)

    def create(self, validated_data):
        if 'is_active' not in self.initial_data:
            validated_data['is_active'] = True
        return super().create(validated_data)


class MonitoringSessionSerializer(serializers.ModelSerializer):
    started_by_username = serializers.CharField(source='started_by.username', read_only=True, default='')

    class Meta:
        model = MonitoringSession
        fields = [
            'id', 'session_id', 'construction_site', 'site_id_snapshot', 'site_name_snapshot',
            'camera', 'camera_id_snapshot', 'zone', 'source_type', 'status',
            'started_by_username', 'started_at', 'ended_at',
            'frames_processed', 'evaluated_ppe_observations',
            'compliant_ppe_observations', 'violations_detected',
        ]


class AttendanceSerializer(serializers.ModelSerializer):
    worker_detail = WorkerSummarySerializer(source='worker', read_only=True)

    class Meta:
        model = Attendance
        fields = [
            'id', 'worker', 'worker_detail', 'worker_name_snapshot',
            'employee_number_snapshot', 'construction_site', 'site_id_snapshot',
            'site_name_snapshot', 'date', 'entry_time', 'exit_time',
            'status', 'attendance_mode', 'marked_by', 'total_hours',
            'entry_camera', 'exit_camera',
            'entry_camera_id_snapshot', 'exit_camera_id_snapshot',
            'entry_confidence', 'exit_confidence',
        ]


class ShiftSerializer(serializers.ModelSerializer):
    worker_detail = WorkerSummarySerializer(source='worker', read_only=True)

    class Meta:
        model = Shift
        fields = ['id', 'worker', 'worker_detail', 'date', 'shift_type', 'status']


class ViolationEvidenceSerializer(serializers.ModelSerializer):
    class Meta:
        model = ViolationEvidence
        fields = ['id', 'file_path', 'worker_bbox', 'ppe_snapshot', 'missing_ppe_category', 'captured_at']


class ViolationReviewSerializer(serializers.ModelSerializer):
    class Meta:
        model = ViolationReview
        fields = [
            'id', 'reviewed_by_username', 'decision', 'previous_status',
            'notes', 'ai_preserved_type', 'ai_preserved_confidence', 'reviewed_at',
        ]


class ViolationSerializer(serializers.ModelSerializer):
    worker_detail = WorkerSummarySerializer(source='worker', read_only=True)
    camera_detail = CameraSerializer(source='camera', read_only=True)
    missing_ppe_category = serializers.SerializerMethodField()
    evidence_records = ViolationEvidenceSerializer(many=True, read_only=True)
    reviews = ViolationReviewSerializer(many=True, read_only=True)

    class Meta:
        model = Violation
        fields = [
            'id', 'violation_id', 'worker', 'worker_detail',
            'worker_id_snapshot', 'worker_name_snapshot', 'employee_number_snapshot',
            'violation_type', 'missing_ppe_category', 'violation_description', 'severity',
            'ai_detected_type', 'ai_confidence_score', 'model_version',
            'ppe_evaluation_snapshot', 'worker_bbox',
            'construction_site', 'site_id', 'site_name_snapshot', 'monitoring_session',
            'camera', 'camera_detail', 'camera_id_snapshot', 'camera_name_snapshot',
            'building', 'floor', 'zone',
            'source_file', 'source_type', 'timestamp', 'start_time',
            'end_time', 'duration_seconds', 'confidence_score', 'tracking_id',
            'snapshot', 'evidence_image_path', 'status', 'review_status',
            'review_notes', 'resolved_at', 'resolved_by',
            'is_archived', 'archived_at', 'archived_by',
            'evidence_records', 'reviews',
        ]

    @staticmethod
    def get_missing_ppe_category(obj):
        mapping = {
            'Helmet Missing': 'Safety Helmet',
            'Safety Vest Missing': 'Safety Vest',
            'Gloves Missing': 'Gloves',
            'Boots Missing': 'Safety Boots',
            'Fire Hazard': 'Fire / Smoke Hazard',
            'Restricted Area': 'Restricted Zone Breach',
            'Unrecognized Intruder': 'Unregistered Person',
        }
        return mapping.get(obj.violation_type, obj.violation_type)


class PPESeverityRuleSerializer(serializers.ModelSerializer):
    site_name = serializers.CharField(source='construction_site.site_name', read_only=True, default='Global Default')

    class Meta:
        model = PPESeverityRule
        fields = ['id', 'violation_type', 'construction_site', 'site_name', 'severity', 'is_active', 'updated_at']


class AdminAuditLogSerializer(serializers.ModelSerializer):
    class Meta:
        model = AdminAuditLog
        fields = [
            'id', 'action', 'target_model', 'target_id',
            'description', 'details', 'admin_username', 'timestamp',
        ]


class AISystemConfigSerializer(serializers.ModelSerializer):
    class Meta:
        model = AISystemConfig
        fields = [
            'id', 'processing_fps', 'confidence_threshold', 'frame_skip',
            'face_recognition_threshold', 'violation_cooldown_seconds',
            'attendance_cooldown_seconds', 'updated_at',
        ]


class MediaFileSerializer(serializers.ModelSerializer):
    class Meta:
        model = MediaFile
        fields = ['id', 'file_name', 'file_type', 'file_path', 'uploaded_at', 'output_path', 'detection_summary']


class NotificationSerializer(serializers.ModelSerializer):
    violation_detail = ViolationSerializer(source='violation', read_only=True)

    class Meta:
        model = Notification
        fields = ['id', 'violation', 'violation_detail', 'message', 'is_read', 'created_at']


class SystemReportSerializer(serializers.ModelSerializer):
    class Meta:
        model = SystemReport
        fields = [
            'id', 'title', 'report_type', 'file_format', 'construction_site',
            'site_name_snapshot', 'date_from', 'date_to', 'report_metadata',
            'generated_at', 'file_path', 'record_count',
        ]


class AnalysisJobSerializer(serializers.ModelSerializer):
    class Meta:
        model = AnalysisJob
        fields = [
            'job_id', 'job_type', 'status', 'source_name', 'result',
            'error_message', 'retry_count', 'max_retries',
            'processing_time_ms', 'created_at', 'updated_at', 'completed_at',
        ]
