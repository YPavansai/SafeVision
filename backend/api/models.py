from django.db import models
from django.contrib.auth.models import User
from django.utils import timezone
import uuid


class Camera(models.Model):
    PURPOSE_CHOICES = [
        ('entry', 'Entry Gate'),
        ('exit', 'Exit Gate'),
        ('both', 'Entry / Exit Kiosk'),
        ('ppe_monitoring', 'PPE & Safety Monitoring'),
    ]
    STATUS_CHOICES = [
        ('Active', 'Active'),
        ('Inactive', 'Inactive'),
        ('Maintenance', 'Maintenance'),
    ]

    camera_id = models.CharField(max_length=50, unique=True, db_index=True)
    camera_name = models.CharField(max_length=120)
    site_id = models.CharField(max_length=80, default='Construction Site A', db_index=True)
    building = models.CharField(max_length=100, default='Main Building')
    floor = models.CharField(max_length=60, default='Ground Floor')
    zone = models.CharField(max_length=80, default='Zone 1', db_index=True)
    monitoring_area = models.CharField(max_length=150, default='General Site Perimeter')
    purpose = models.CharField(max_length=30, choices=PURPOSE_CHOICES, default='ppe_monitoring', db_index=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Active', db_index=True)
    stream_url = models.CharField(max_length=500, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['camera_id']

    def location_snapshot(self):
        return {
            'camera_id_snapshot': self.camera_id,
            'camera_name_snapshot': self.camera_name,
            'site_id': self.site_id,
            'building': self.building,
            'floor': self.floor,
            'zone': self.zone,
        }

    def __str__(self):
        return f"{self.camera_id} ({self.site_id} / {self.zone})"


class Worker(models.Model):
    ROLE_CHOICES = [
        ('Laborer', 'Site Laborer'),
        ('Supervisor', 'Site Supervisor'),
        ('Engineer', 'Safety Engineer'),
        ('Electrician', 'Electrician'),
        ('Operator', 'Equipment Operator'),
    ]

    DEPARTMENT_CHOICES = [
        ('Civil', 'Civil Construction'),
        ('Electrical', 'Electrical & Wiring'),
        ('Mechanical', 'Heavy Machinery'),
        ('Safety', 'Safety & Compliance'),
    ]

    worker_id = models.CharField(max_length=50, unique=True)
    employee_number = models.CharField(max_length=50, unique=True, null=True, blank=True, db_index=True)
    full_name = models.CharField(max_length=150)
    phone_number = models.CharField(max_length=20)
    role = models.CharField(max_length=50, choices=ROLE_CHOICES, default='Laborer')
    department = models.CharField(max_length=50, choices=DEPARTMENT_CHOICES, default='Civil', db_index=True)
    photo = models.ImageField(upload_to='worker_photos/', null=True, blank=True)
    joining_date = models.DateField()
    face_encoding = models.JSONField(null=True, blank=True, help_text="Normalized facial biometric embedding centroid")
    face_enrolled = models.BooleanField(default=False, db_index=True)
    safety_score = models.IntegerField(default=100)
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    def save(self, *args, **kwargs):
        if not self.employee_number and self.worker_id:
            self.employee_number = f"EMP-{self.worker_id}"
        if self.face_encoding and not self.face_enrolled:
            self.face_enrolled = True
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.worker_id} - {self.full_name}"


class WorkerFace(models.Model):
    worker = models.ForeignKey(Worker, on_delete=models.CASCADE, related_name='registered_faces')
    photo = models.ImageField(upload_to='faces/', null=True, blank=True)
    embedding_vector = models.JSONField(null=True, blank=True)
    embedding_hash = models.CharField(max_length=64, blank=True, default='', db_index=True)
    quality_score = models.FloatField(default=0.0)
    lighting_status = models.CharField(max_length=30, default='Optimal')
    angle_label = models.CharField(max_length=30, default='Frontal')
    is_aligned = models.BooleanField(default=False)
    registered_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-registered_at']

    def __str__(self):
        return f"Face template for {self.worker.full_name} ({self.angle_label})"


class Attendance(models.Model):
    STATUS_CHOICES = [
        ('Present', 'Present'),
        ('Late', 'Late'),
        ('Left Early', 'Left Early'),
        ('Completed', 'Shift Completed'),
    ]
    MODE_CHOICES = [
        ('FACE_RECOGNITION', 'Face Recognition (Automatic)'),
        ('Manual', 'Manual (Admin Selection)'),
        ('Automatic', 'Automatic (Legacy)'),
    ]

    worker = models.ForeignKey(Worker, on_delete=models.CASCADE, related_name='attendances')
    worker_name_snapshot = models.CharField(max_length=150, blank=True, default='')
    employee_number_snapshot = models.CharField(max_length=50, blank=True, default='')
    date = models.DateField(default=timezone.localdate, db_index=True)
    entry_time = models.DateTimeField(null=True, blank=True)
    exit_time = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Present', db_index=True)
    attendance_mode = models.CharField(max_length=20, choices=MODE_CHOICES, default='FACE_RECOGNITION', db_index=True)
    marked_by = models.CharField(max_length=100, blank=True, default='')
    total_hours = models.FloatField(default=0.0)
    entry_camera = models.ForeignKey(Camera, on_delete=models.SET_NULL, null=True, blank=True, related_name='entry_attendances')
    exit_camera = models.ForeignKey(Camera, on_delete=models.SET_NULL, null=True, blank=True, related_name='exit_attendances')
    entry_camera_id_snapshot = models.CharField(max_length=50, blank=True, default='')
    exit_camera_id_snapshot = models.CharField(max_length=50, blank=True, default='')
    entry_confidence = models.FloatField(null=True, blank=True)
    exit_confidence = models.FloatField(null=True, blank=True)

    class Meta:
        ordering = ['-date', '-entry_time']
        constraints = [
            models.UniqueConstraint(fields=['worker', 'date'], name='unique_worker_attendance_per_day'),
        ]
        indexes = [
            models.Index(fields=['date', 'status']),
        ]

    def save(self, *args, **kwargs):
        if self.worker_id:
            if not self.worker_name_snapshot:
                self.worker_name_snapshot = self.worker.full_name
            if not self.employee_number_snapshot:
                self.employee_number_snapshot = self.worker.employee_number or self.worker.worker_id
        super().save(*args, **kwargs)

    def __str__(self):
        return f"Attendance {self.worker.worker_id} - {self.date}"


class Shift(models.Model):
    SHIFT_TYPES = [
        ('Morning', 'Morning Shift (08:00 - 16:00)'),
        ('Evening', 'Evening Shift (16:00 - 00:00)'),
        ('Night', 'Night Shift (00:00 - 08:00)'),
    ]

    worker = models.ForeignKey(Worker, on_delete=models.CASCADE, related_name='shifts')
    date = models.DateField(db_index=True)
    shift_type = models.CharField(max_length=20, choices=SHIFT_TYPES, default='Morning')
    status = models.CharField(max_length=20, default='Scheduled')

    def __str__(self):
        return f"{self.shift_type} Shift - {self.worker.full_name}"


class Violation(models.Model):
    SEVERITY_CHOICES = [
        ('Low', 'Low Risk'),
        ('Medium', 'Medium Hazard'),
        ('High', 'High Severity'),
        ('Critical', 'Critical Danger'),
    ]

    VIOLATION_TYPES = [
        ('Helmet Missing', 'Helmet Missing'),
        ('Safety Vest Missing', 'Safety Vest Missing'),
        ('Gloves Missing', 'Gloves Missing'),
        ('Boots Missing', 'Boots Missing'),
        ('Fire Hazard', 'Fire / Smoke Hazard'),
        ('Restricted Area', 'Restricted Area Violation'),
        ('Unrecognized Intruder', 'Unrecognized Intruder'),
    ]

    STATUS_CHOICES = [
        ('Pending', 'Pending Resolution'),
        ('Resolved', 'Resolved'),
    ]

    REVIEW_STATUS_CHOICES = [
        ('Pending Review', 'Pending Review'),
        ('Confirmed', 'Confirmed'),
        ('Rejected', 'Rejected'),
        ('Resolved', 'Resolved'),
    ]

    violation_id = models.CharField(max_length=50, unique=True, default=uuid.uuid4)
    worker = models.ForeignKey(Worker, on_delete=models.SET_NULL, null=True, blank=True, related_name='violations')
    worker_id_snapshot = models.CharField(max_length=50, blank=True, default='UNIDENTIFIED', db_index=True)
    worker_name_snapshot = models.CharField(max_length=150, blank=True, default='UNIDENTIFIED')
    employee_number_snapshot = models.CharField(max_length=50, blank=True, default='')

    violation_type = models.CharField(max_length=50, choices=VIOLATION_TYPES, db_index=True)
    violation_description = models.TextField(blank=True, default='')
    severity = models.CharField(max_length=20, choices=SEVERITY_CHOICES, default='High', db_index=True)

    # Camera & historical location snapshot (immutable after capture)
    camera = models.ForeignKey(Camera, on_delete=models.SET_NULL, null=True, blank=True, related_name='violations')
    camera_id_snapshot = models.CharField(max_length=50, blank=True, default='', db_index=True)
    camera_name_snapshot = models.CharField(max_length=120, blank=True, default='')
    site_id = models.CharField(max_length=80, blank=True, default='', db_index=True)
    building = models.CharField(max_length=100, blank=True, default='')
    floor = models.CharField(max_length=60, blank=True, default='')
    zone = models.CharField(max_length=80, blank=True, default='', db_index=True)

    source_file = models.CharField(max_length=255, default='Live Camera')
    source_type = models.CharField(max_length=50, default='Pre-built Video')
    timestamp = models.DateTimeField(auto_now_add=True, db_index=True)
    start_time = models.DateTimeField(null=True, blank=True)
    end_time = models.DateTimeField(null=True, blank=True)
    duration_seconds = models.FloatField(default=0.0)
    confidence_score = models.FloatField(default=95.0)
    tracking_id = models.CharField(max_length=50, null=True, blank=True)
    snapshot = models.ImageField(upload_to='violations/', null=True, blank=True)
    evidence_image_path = models.CharField(max_length=500, blank=True, default='')

    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Pending', db_index=True)
    review_status = models.CharField(max_length=30, choices=REVIEW_STATUS_CHOICES, default='Pending Review', db_index=True)
    review_notes = models.TextField(blank=True, default='')
    resolved_at = models.DateTimeField(null=True, blank=True)
    resolved_by = models.CharField(max_length=100, null=True, blank=True)

    class Meta:
        ordering = ['-timestamp']
        indexes = [
            models.Index(fields=['site_id', 'zone', '-timestamp']),
            models.Index(fields=['review_status', '-timestamp']),
            models.Index(fields=['camera_id_snapshot', '-timestamp']),
        ]

    def save(self, *args, **kwargs):
        if self.worker is not None:
            if not self.worker_id_snapshot or self.worker_id_snapshot == 'UNIDENTIFIED':
                self.worker_id_snapshot = self.worker.worker_id
            if not self.worker_name_snapshot or self.worker_name_snapshot == 'UNIDENTIFIED':
                self.worker_name_snapshot = self.worker.full_name
            if not self.employee_number_snapshot:
                self.employee_number_snapshot = self.worker.employee_number or self.worker.worker_id
        else:
            self.worker_id_snapshot = self.worker_id_snapshot or 'UNIDENTIFIED'
            self.worker_name_snapshot = self.worker_name_snapshot or 'UNIDENTIFIED'

        if self.camera is not None and not self.camera_id_snapshot:
            self.camera_id_snapshot = self.camera.camera_id
            self.camera_name_snapshot = self.camera.camera_name
            self.site_id = self.site_id or self.camera.site_id
            self.building = self.building or self.camera.building
            self.floor = self.floor or self.camera.floor
            self.zone = self.zone or self.camera.zone

        # Keep status and review_status synchronized
        if self.review_status in ('Resolved', 'Rejected'):
            self.status = 'Resolved'
        elif self.status == 'Resolved' and self.review_status == 'Pending Review':
            self.review_status = 'Resolved'

        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.violation_id} - {self.violation_type} ({self.severity})"


class AISystemConfig(models.Model):
    processing_fps = models.IntegerField(default=10)
    confidence_threshold = models.FloatField(default=0.35)
    frame_skip = models.IntegerField(default=2)
    face_recognition_threshold = models.FloatField(default=55.0)
    violation_cooldown_seconds = models.IntegerField(default=60)
    attendance_cooldown_seconds = models.IntegerField(default=60)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"AI Config (FPS: {self.processing_fps}, Conf: {self.confidence_threshold}, Skip: {self.frame_skip})"


class MediaFile(models.Model):
    FILE_TYPES = [
        ('video', 'Video Stream'),
        ('image', 'Static Image'),
    ]

    file_name = models.CharField(max_length=255)
    file_type = models.CharField(max_length=10, choices=FILE_TYPES, db_index=True)
    file_path = models.FileField(upload_to='media_files/')
    uploaded_at = models.DateTimeField(auto_now_add=True, db_index=True)
    output_path = models.CharField(max_length=255, null=True, blank=True)
    detection_summary = models.JSONField(null=True, blank=True)

    def __str__(self):
        return f"{self.file_name} ({self.file_type})"


class Notification(models.Model):
    violation = models.ForeignKey(Violation, on_delete=models.CASCADE, related_name='notifications')
    message = models.TextField()
    is_read = models.BooleanField(default=False, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at']


class SystemReport(models.Model):
    REPORT_TYPES = [
        ('daily_attendance', 'Daily Attendance Report'),
        ('weekly_summary', 'Weekly Safety Report'),
        ('monthly_compliance', 'Monthly Compliance Report'),
        ('worker_activity', 'Worker Activity Log'),
        ('violations_export', 'Violation Export Report'),
    ]

    FORMAT_CHOICES = [
        ('pdf', 'PDF Document'),
        ('csv', 'CSV Table'),
        ('xlsx', 'Excel Spreadsheet'),
    ]

    report_type = models.CharField(max_length=50, choices=REPORT_TYPES, db_index=True)
    file_format = models.CharField(max_length=10, choices=FORMAT_CHOICES)
    generated_at = models.DateTimeField(auto_now_add=True, db_index=True)
    file_path = models.CharField(max_length=255)
    record_count = models.IntegerField(default=0)

    def __str__(self):
        return f"Report {self.report_type} ({self.file_format})"


class AnalysisJob(models.Model):
    JOB_TYPES = [
        ('image', 'Image Analysis'),
        ('video', 'Video Analysis'),
    ]
    STATUS_CHOICES = [
        ('Pending', 'Pending'),
        ('Processing', 'Processing'),
        ('Completed', 'Completed'),
        ('Failed', 'Failed'),
    ]

    job_id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True)
    job_type = models.CharField(max_length=20, choices=JOB_TYPES, default='image')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Pending', db_index=True)
    source_name = models.CharField(max_length=255)
    file_hash = models.CharField(max_length=64, null=True, blank=True, db_index=True)
    input_path = models.CharField(max_length=500)
    media_file = models.ForeignKey(MediaFile, on_delete=models.SET_NULL, null=True, blank=True, related_name='jobs')
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='analysis_jobs')
    result = models.JSONField(null=True, blank=True)
    error_message = models.TextField(blank=True, default='')
    retry_count = models.IntegerField(default=0)
    max_retries = models.IntegerField(default=2)
    processing_time_ms = models.FloatField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"Job {self.job_id} ({self.status})"
