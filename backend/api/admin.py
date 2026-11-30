from django.contrib import admin
from .models import Camera, Worker, WorkerFace, Attendance, Shift, Violation, MediaFile, Notification, SystemReport, AnalysisJob


@admin.register(Camera)
class CameraAdmin(admin.ModelAdmin):
    list_display = ('camera_id', 'camera_name', 'site_id', 'building', 'floor', 'zone', 'purpose', 'status')
    search_fields = ('camera_id', 'camera_name', 'site_id', 'zone')
    list_filter = ('site_id', 'purpose', 'status')


@admin.register(Worker)
class WorkerAdmin(admin.ModelAdmin):
    list_display = ('worker_id', 'employee_number', 'full_name', 'role', 'department', 'face_enrolled', 'safety_score', 'is_active', 'joining_date')
    search_fields = ('worker_id', 'employee_number', 'full_name', 'phone_number')
    list_filter = ('role', 'department', 'is_active', 'face_enrolled')


@admin.register(Attendance)
class AttendanceAdmin(admin.ModelAdmin):
    list_display = ('worker', 'date', 'entry_time', 'exit_time', 'entry_camera_id_snapshot', 'exit_camera_id_snapshot', 'total_hours', 'status')
    list_filter = ('status', 'date')


@admin.register(Violation)
class ViolationAdmin(admin.ModelAdmin):
    list_display = ('violation_id', 'worker_name_snapshot', 'violation_type', 'severity', 'site_id', 'zone', 'camera_id_snapshot', 'review_status', 'timestamp')
    list_filter = ('severity', 'review_status', 'status', 'violation_type', 'site_id')


admin.site.register(WorkerFace)
admin.site.register(Shift)
admin.site.register(MediaFile)
admin.site.register(Notification)
admin.site.register(SystemReport)
admin.site.register(AnalysisJob)
