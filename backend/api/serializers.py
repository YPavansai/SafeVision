from rest_framework import serializers
from django.contrib.auth.models import User
from .models import (
    Camera, Worker, WorkerFace, Attendance, Shift,
    Violation, MediaFile, Notification, SystemReport,
    AISystemConfig, AnalysisJob
)
from .security import sanitize_text


class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ['id', 'username', 'email', 'first_name', 'last_name', 'is_staff']
        read_only_fields = ['id', 'username', 'is_staff']


class CameraSerializer(serializers.ModelSerializer):
    class Meta:
        model = Camera
        fields = [
            'id', 'camera_id', 'camera_name', 'site_id', 'building',
            'floor', 'zone', 'monitoring_area', 'purpose', 'status',
            'stream_url', 'created_at', 'updated_at'
        ]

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


class WorkerSerializer(serializers.ModelSerializer):
    registered_faces = WorkerFaceSerializer(many=True, read_only=True)
    enrolled_faces_count = serializers.SerializerMethodField()

    class Meta:
        model = Worker
        fields = [
            'id', 'worker_id', 'employee_number', 'full_name', 'phone_number', 'role',
            'department', 'photo', 'joining_date', 'face_enrolled',
            'enrolled_faces_count', 'safety_score', 'is_active',
            'created_at', 'updated_at', 'registered_faces'
        ]
        # Never expose raw face_encoding over REST API responses
        read_only_fields = ['face_enrolled', 'created_at', 'updated_at']

    def get_enrolled_faces_count(self, obj):
        if hasattr(obj, '_prefetched_objects_cache') and 'registered_faces' in obj._prefetched_objects_cache:
            return len(obj._prefetched_objects_cache['registered_faces'])
        count = obj.registered_faces.count()
        if count == 0 and obj.face_enrolled:
            return 1
        return count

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

    def create(self, validated_data):
        if 'is_active' not in self.initial_data:
            validated_data['is_active'] = True
        return super().create(validated_data)


class AttendanceSerializer(serializers.ModelSerializer):
    worker_detail = WorkerSummarySerializer(source='worker', read_only=True)

    class Meta:
        model = Attendance
        fields = [
            'id', 'worker', 'worker_detail', 'worker_name_snapshot',
            'employee_number_snapshot', 'date', 'entry_time', 'exit_time',
            'status', 'attendance_mode', 'marked_by', 'total_hours',
            'entry_camera', 'exit_camera',
            'entry_camera_id_snapshot', 'exit_camera_id_snapshot',
            'entry_confidence', 'exit_confidence'
        ]


class ShiftSerializer(serializers.ModelSerializer):
    worker_detail = WorkerSummarySerializer(source='worker', read_only=True)

    class Meta:
        model = Shift
        fields = ['id', 'worker', 'worker_detail', 'date', 'shift_type', 'status']


class ViolationSerializer(serializers.ModelSerializer):
    worker_detail = WorkerSummarySerializer(source='worker', read_only=True)
    camera_detail = CameraSerializer(source='camera', read_only=True)
    missing_ppe_category = serializers.SerializerMethodField()

    class Meta:
        model = Violation
        fields = [
            'id', 'violation_id', 'worker', 'worker_detail',
            'worker_id_snapshot', 'worker_name_snapshot', 'employee_number_snapshot',
            'violation_type', 'missing_ppe_category', 'violation_description', 'severity',
            'camera', 'camera_detail', 'camera_id_snapshot', 'camera_name_snapshot',
            'site_id', 'building', 'floor', 'zone',
            'source_file', 'source_type', 'timestamp', 'start_time',
            'end_time', 'duration_seconds', 'confidence_score', 'tracking_id',
            'snapshot', 'evidence_image_path', 'status', 'review_status',
            'review_notes', 'resolved_at', 'resolved_by'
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


class AISystemConfigSerializer(serializers.ModelSerializer):
    class Meta:
        model = AISystemConfig
        fields = [
            'id', 'processing_fps', 'confidence_threshold', 'frame_skip',
            'face_recognition_threshold', 'violation_cooldown_seconds',
            'attendance_cooldown_seconds', 'updated_at'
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
        fields = ['id', 'report_type', 'file_format', 'generated_at', 'file_path', 'record_count']


class AnalysisJobSerializer(serializers.ModelSerializer):
    class Meta:
        model = AnalysisJob
        fields = [
            'job_id', 'job_type', 'status', 'source_name', 'result',
            'error_message', 'retry_count', 'max_retries',
            'processing_time_ms', 'created_at', 'updated_at', 'completed_at'
        ]
