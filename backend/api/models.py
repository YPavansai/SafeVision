from django.db import models
from django.contrib.auth.models import User
from django.utils import timezone
import uuid


def _generate_site_id():
    return f"SITE-{uuid.uuid4().hex[:6].upper()}"


def _generate_session_id():
    return f"MON-{uuid.uuid4().hex[:8].upper()}"


class ConstructionSite(models.Model):
    STATUS_CHOICES = [
        ('Active', 'Active'),
        ('Inactive', 'Inactive'),
    ]

    site_id = models.CharField(max_length=50, unique=True, default=_generate_site_id, db_index=True)
    site_name = models.CharField(max_length=150, db_index=True)
    site_code = models.CharField(max_length=50, unique=True, db_index=True)
    construction_company = models.CharField(max_length=150, blank=True, default='')
    project_name = models.CharField(max_length=150, blank=True, default='')
    address = models.TextField(blank=True, default='')
    city = models.CharField(max_length=100, blank=True, default='')
    state = models.CharField(max_length=100, blank=True, default='')
    description = models.TextField(blank=True, default='')
    start_date = models.DateField(default=timezone.localdate)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Active', db_index=True)
    last_monitoring_activity = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at', 'site_name']

    def save(self, *args, **kwargs):
        if not self.site_id:
            self.site_id = _generate_site_id()
        if not self.site_code:
            self.site_code = self.site_id
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.site_code} - {self.site_name} ({self.status})"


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
    CAMERA_TYPES = [
        ('Laptop Webcam', 'Laptop Webcam'),
        ('Uploaded Video', 'Uploaded Video'),
        ('Uploaded Image', 'Uploaded Image'),
        ('IP Stream', 'IP Stream'),
    ]

    camera_id = models.CharField(max_length=50, unique=True, db_index=True)
    camera_name = models.CharField(max_length=120)
    construction_site = models.ForeignKey(ConstructionSite, on_delete=models.SET_NULL, null=True, blank=True, related_name='cameras')
    site_id = models.CharField(max_length=80, default='Construction Site A', db_index=True)
    building = models.CharField(max_length=100, default='Main Building')
    floor = models.CharField(max_length=60, default='Ground Floor')
    zone = models.CharField(max_length=80, default='Zone 1', db_index=True)
    monitoring_area = models.CharField(max_length=150, default='General Site Perimeter')
    camera_type = models.CharField(max_length=40, choices=CAMERA_TYPES, default='Laptop Webcam', db_index=True)
    purpose = models.CharField(max_length=30, choices=PURPOSE_CHOICES, default='ppe_monitoring', db_index=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Active', db_index=True)
    stream_url = models.CharField(max_length=500, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['camera_id']

    def save(self, *args, **kwargs):
        if self.construction_site is not None:
            self.site_id = self.construction_site.site_name
        super().save(*args, **kwargs)

    def location_snapshot(self):
        return {
            'camera_id_snapshot': self.camera_id,
            'camera_name_snapshot': self.camera_name,
            'camera_type': self.camera_type,
            'construction_site_id': self.construction_site.pk if self.construction_site else None,
            'site_code': self.construction_site.site_code if self.construction_site else '',
            'site_id': self.construction_site.site_id if self.construction_site else self.site_id,
            'site_name': self.construction_site.site_name if self.construction_site else self.site_id,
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


class WorkerSiteAssignment(models.Model):
    STATUS_CHOICES = [
        ('Active', 'Active'),
        ('Transferred', 'Transferred'),
        ('Completed', 'Completed'),
    ]

    worker = models.ForeignKey(Worker, on_delete=models.CASCADE, related_name='site_assignments')
    construction_site = models.ForeignKey(ConstructionSite, on_delete=models.PROTECT, related_name='worker_assignments')
    assigned_role = models.CharField(max_length=80, blank=True, default='')
    start_date = models.DateField(default=timezone.localdate, db_index=True)
    end_date = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Active', db_index=True)
    notes = models.TextField(blank=True, default='')
    assigned_by = models.CharField(max_length=100, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-start_date', '-created_at']
        indexes = [
            models.Index(fields=['worker', 'status']),
            models.Index(fields=['construction_site', 'status']),
        ]

    def __str__(self):
        return f"{self.worker.worker_id} -> {self.construction_site.site_name} ({self.status})"


class MonitoringSession(models.Model):
    STATUS_CHOICES = [
        ('Active', 'Active'),
        ('Stopped', 'Stopped'),
    ]

    session_id = models.CharField(max_length=60, unique=True, default=_generate_session_id, db_index=True)
    construction_site = models.ForeignKey(ConstructionSite, on_delete=models.SET_NULL, null=True, blank=True, related_name='monitoring_sessions')
    site_id_snapshot = models.CharField(max_length=80, blank=True, default='', db_index=True)
    site_name_snapshot = models.CharField(max_length=150, blank=True, default='')
    camera = models.ForeignKey(Camera, on_delete=models.SET_NULL, null=True, blank=True, related_name='monitoring_sessions')
    camera_id_snapshot = models.CharField(max_length=50, blank=True, default='')
    zone = models.CharField(max_length=80, blank=True, default='')
    source_type = models.CharField(max_length=40, default='Laptop Webcam')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Active', db_index=True)
    started_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='monitoring_sessions')
    started_at = models.DateTimeField(auto_now_add=True, db_index=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    frames_processed = models.IntegerField(default=0)
    evaluated_ppe_observations = models.IntegerField(default=0)
    compliant_ppe_observations = models.IntegerField(default=0)
    violations_detected = models.IntegerField(default=0)

    class Meta:
        ordering = ['-started_at']
        indexes = [
            models.Index(fields=['construction_site', '-started_at']),
            models.Index(fields=['status', '-started_at']),
        ]

    def save(self, *args, **kwargs):
        if not self.session_id:
            self.session_id = _generate_session_id()
        if self.construction_site is not None:
            self.site_id_snapshot = self.site_id_snapshot or self.construction_site.site_id
            self.site_name_snapshot = self.site_name_snapshot or self.construction_site.site_name
        if self.camera is not None:
            self.camera_id_snapshot = self.camera_id_snapshot or self.camera.camera_id
            self.zone = self.zone or self.camera.zone
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.session_id} ({self.site_name_snapshot or 'Unassigned'} / {self.status})"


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
    construction_site = models.ForeignKey(ConstructionSite, on_delete=models.SET_NULL, null=True, blank=True, related_name='attendances')
    site_id_snapshot = models.CharField(max_length=80, blank=True, default='', db_index=True)
    site_name_snapshot = models.CharField(max_length=150, blank=True, default='')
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
            models.Index(fields=['construction_site', 'date']),
        ]

    def save(self, *args, **kwargs):
        if self.worker_id:
            if not self.worker_name_snapshot:
                self.worker_name_snapshot = self.worker.full_name
            if not self.employee_number_snapshot:
                self.employee_number_snapshot = self.worker.employee_number or self.worker.worker_id
        if self.construction_site is not None:
            self.site_id_snapshot = self.site_id_snapshot or self.construction_site.site_id
            self.site_name_snapshot = self.site_name_snapshot or self.construction_site.site_name
        elif self.entry_camera is not None and self.entry_camera.construction_site is not None:
            self.construction_site = self.entry_camera.construction_site
            self.site_id_snapshot = self.construction_site.site_id
            self.site_name_snapshot = self.construction_site.site_name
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
        ('False Positive', 'False Positive'),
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

    # Immutable AI origin fields preserved regardless of subsequent admin review edits
    ai_detected_type = models.CharField(max_length=50, blank=True, default='')
    ai_confidence_score = models.FloatField(null=True, blank=True)
    model_version = models.CharField(max_length=80, blank=True, default='')
    ppe_evaluation_snapshot = models.JSONField(null=True, blank=True)
    worker_bbox = models.JSONField(null=True, blank=True)

    # Site, Camera & historical location snapshot (immutable after capture)
    construction_site = models.ForeignKey(ConstructionSite, on_delete=models.SET_NULL, null=True, blank=True, related_name='violations')
    site_name_snapshot = models.CharField(max_length=150, blank=True, default='')
    monitoring_session = models.ForeignKey(MonitoringSession, on_delete=models.SET_NULL, null=True, blank=True, related_name='violations')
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

    is_archived = models.BooleanField(default=False, db_index=True)
    archived_at = models.DateTimeField(null=True, blank=True)
    archived_by = models.CharField(max_length=100, blank=True, default='')

    class Meta:
        ordering = ['-timestamp']
        indexes = [
            models.Index(fields=['site_id', 'zone', '-timestamp']),
            models.Index(fields=['construction_site', 'is_archived', '-timestamp']),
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

        if not self.ai_detected_type:
            self.ai_detected_type = self.violation_type
        if self.ai_confidence_score is None:
            self.ai_confidence_score = self.confidence_score

        if self.camera is not None:
            if not self.camera_id_snapshot:
                self.camera_id_snapshot = self.camera.camera_id
                self.camera_name_snapshot = self.camera.camera_name
            if self.construction_site is None and self.camera.construction_site is not None:
                self.construction_site = self.camera.construction_site
            self.site_id = self.site_id or self.camera.site_id
            self.building = self.building or self.camera.building
            self.floor = self.floor or self.camera.floor
            self.zone = self.zone or self.camera.zone

        if self.construction_site is not None:
            self.site_name_snapshot = self.site_name_snapshot or self.construction_site.site_name
            if not self.site_id:
                self.site_id = self.construction_site.site_name

        # Keep status and review_status synchronized
        if self.review_status in ('Resolved', 'Rejected', 'False Positive'):
            self.status = 'Resolved'
        elif self.status == 'Resolved' and self.review_status == 'Pending Review':
            self.review_status = 'Resolved'

        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.violation_id} - {self.violation_type} ({self.severity})"


class ViolationEvidence(models.Model):
    violation = models.ForeignKey(Violation, on_delete=models.CASCADE, related_name='evidence_records')
    file_path = models.CharField(max_length=500, blank=True, default='')
    worker_bbox = models.JSONField(null=True, blank=True)
    ppe_snapshot = models.JSONField(null=True, blank=True)
    missing_ppe_category = models.CharField(max_length=80, blank=True, default='')
    captured_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-captured_at']


class ViolationReview(models.Model):
    violation = models.ForeignKey(Violation, on_delete=models.CASCADE, related_name='reviews')
    reviewed_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='violation_reviews')
    reviewed_by_username = models.CharField(max_length=100, blank=True, default='')
    decision = models.CharField(max_length=30)
    previous_status = models.CharField(max_length=30, blank=True, default='')
    notes = models.TextField(blank=True, default='')
    ai_preserved_type = models.CharField(max_length=50, blank=True, default='')
    ai_preserved_confidence = models.FloatField(null=True, blank=True)
    reviewed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-reviewed_at']


class PPESeverityRule(models.Model):
    violation_type = models.CharField(max_length=50, db_index=True)
    construction_site = models.ForeignKey(ConstructionSite, on_delete=models.CASCADE, null=True, blank=True, related_name='severity_rules')
    severity = models.CharField(max_length=20, choices=Violation.SEVERITY_CHOICES, default='High')
    is_active = models.BooleanField(default=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['violation_type', 'id']
        constraints = [
            models.UniqueConstraint(fields=['violation_type', 'construction_site'], name='unique_severity_rule_per_site'),
        ]

    def __str__(self):
        scope = self.construction_site.site_name if self.construction_site else 'Global Default'
        return f"{self.violation_type} -> {self.severity} ({scope})"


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
        ('individual_site', 'Individual Site Compliance Report'),
        ('all_sites_summary', 'All-Sites Summary Report'),
        ('daily_attendance', 'Daily Attendance Report'),
        ('daily_safety', 'Daily Safety Report'),
        ('weekly_summary', 'Weekly Safety Report'),
        ('monthly_compliance', 'Monthly Compliance Report'),
        ('worker_activity', 'Worker Activity Log'),
        ('worker_violations', 'Worker-Specific Violation Report'),
        ('ppe_category', 'PPE Category Violation Report'),
        ('critical_violations', 'Critical Violation Report'),
        ('violations_export', 'Violation Export Report'),
    ]

    FORMAT_CHOICES = [
        ('pdf', 'PDF Document'),
        ('csv', 'CSV Table'),
        ('xlsx', 'Excel Spreadsheet'),
    ]

    title = models.CharField(max_length=200, blank=True, default='')
    report_type = models.CharField(max_length=50, choices=REPORT_TYPES, db_index=True)
    file_format = models.CharField(max_length=10, choices=FORMAT_CHOICES)
    construction_site = models.ForeignKey(ConstructionSite, on_delete=models.SET_NULL, null=True, blank=True, related_name='reports')
    site_name_snapshot = models.CharField(max_length=150, blank=True, default='All Construction Sites')
    date_from = models.DateField(null=True, blank=True)
    date_to = models.DateField(null=True, blank=True)
    report_metadata = models.JSONField(null=True, blank=True)
    generated_at = models.DateTimeField(auto_now_add=True, db_index=True)
    file_path = models.CharField(max_length=255)
    record_count = models.IntegerField(default=0)

    def __str__(self):
        return f"Report {self.report_type} ({self.file_format})"


class AdminAuditLog(models.Model):
    ACTION_CHOICES = [
        ('SITE_CREATED', 'Site Created'),
        ('SITE_UPDATED', 'Site Updated'),
        ('SITE_DEACTIVATED', 'Site Deactivated'),
        ('WORKER_ASSIGNED', 'Worker Assigned'),
        ('WORKER_TRANSFERRED', 'Worker Transferred'),
        ('CAMERA_ADDED', 'Camera Added'),
        ('CAMERA_UPDATED', 'Camera Updated'),
        ('MONITORING_STARTED', 'Monitoring Started'),
        ('MONITORING_STOPPED', 'Monitoring Stopped'),
        ('VIOLATION_REVIEWED', 'Violation Reviewed'),
        ('VIOLATION_ARCHIVED', 'Violation Archived'),
        ('VIOLATION_RESTORED', 'Violation Restored'),
        ('VIOLATION_DELETED', 'Violation Permanently Deleted'),
        ('REPORT_GENERATED', 'Report Generated'),
        ('SEVERITY_RULE_UPDATED', 'Severity Rule Updated'),
    ]

    action = models.CharField(max_length=40, choices=ACTION_CHOICES, db_index=True)
    target_model = models.CharField(max_length=60, blank=True, default='')
    target_id = models.CharField(max_length=80, blank=True, default='')
    description = models.TextField(blank=True, default='')
    details = models.JSONField(null=True, blank=True)
    admin_user = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='audit_logs')
    admin_username = models.CharField(max_length=100, blank=True, default='')
    timestamp = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-timestamp']
        indexes = [
            models.Index(fields=['action', '-timestamp']),
        ]

    def __str__(self):
        return f"[{self.action}] {self.target_model}:{self.target_id} by {self.admin_username}"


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
