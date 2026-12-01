from collections import Counter
from datetime import datetime, time, timedelta
import uuid

from django.core.cache import cache
from django.db import transaction
from django.db.models import Count, Q
from django.db.models.functions import TruncDate, TruncMonth, TruncWeek
from django.utils import timezone
from rest_framework import permissions, viewsets
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.response import Response

from .models import (
    AdminAuditLog,
    Attendance,
    Camera,
    ConstructionSite,
    MonitoringSession,
    PPESeverityRule,
    Violation,
    Worker,
    WorkerSiteAssignment,
)
from .security import sanitize_text
from .serializers import (
    AdminAuditLogSerializer,
    AttendanceSerializer,
    CameraSerializer,
    ConstructionSiteSerializer,
    MonitoringSessionSerializer,
    PPESeverityRuleSerializer,
    ViolationSerializer,
    WorkerSiteAssignmentSerializer,
    WorkerSummarySerializer,
)
from .services import (
    attendance_site_filter_q,
    compute_site_compliance_score,
    record_audit_log,
    resolve_site_from_param,
    site_filter_q,
)


def _invalidate_all_site_caches():
    cache.delete('dashboard_stats:all')
    for s in ConstructionSite.objects.only('id', 'site_id', 'site_code', 'site_name'):
        cache.delete(f"dashboard_stats:{s.pk}")
        cache.delete(f"dashboard_stats:{s.site_id}")
        cache.delete(f"dashboard_stats:{s.site_name}")


def _parse_date_bounds(request):
    df_raw = request.query_params.get('date_from') or request.data.get('date_from') if hasattr(request, 'data') else request.query_params.get('date_from')
    dt_raw = request.query_params.get('date_to') or request.data.get('date_to') if hasattr(request, 'data') else request.query_params.get('date_to')
    df = None
    dt = None
    if df_raw:
        try:
            df = datetime.strptime(str(df_raw)[:10], '%Y-%m-%d').date()
        except ValueError:
            pass
    if dt_raw:
        try:
            dt = datetime.strptime(str(dt_raw)[:10], '%Y-%m-%d').date()
        except ValueError:
            pass
    return df, dt


class ConstructionSiteViewSet(viewsets.ModelViewSet):
    queryset = ConstructionSite.objects.all().order_by('-created_at', 'site_name')
    serializer_class = ConstructionSiteSerializer
    permission_classes = [permissions.IsAdminUser]

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        if self.action == 'list':
            sites = list(self.get_queryset())
            stats_map = {}
            for s in sites:
                base_vio = Violation.objects.filter(is_archived=False).filter(site_filter_q(s))
                comp = compute_site_compliance_score(s)
                stats_map[s.pk] = {
                    'total_assigned_workers': WorkerSiteAssignment.objects.filter(construction_site=s, status='Active').count(),
                    'total_cameras': Camera.objects.filter(construction_site=s).count(),
                    'total_violations': base_vio.count(),
                    'open_violations': base_vio.filter(status='Pending').count(),
                    'critical_violations': base_vio.filter(severity='Critical').count(),
                    'compliance_score': comp['compliance_percentage'],
                }
            ctx['site_stats_map'] = stats_map
        return ctx

    def list(self, request, *args, **kwargs):
        qs = self.get_queryset()
        status_f = request.query_params.get('status')
        search = (request.query_params.get('search') or '').strip()
        if status_f and status_f != 'All':
            qs = qs.filter(status=status_f)
        if search:
            qs = qs.filter(
                Q(site_id__icontains=search)
                | Q(site_name__icontains=search)
                | Q(site_code__icontains=search)
                | Q(city__icontains=search)
                | Q(construction_company__icontains=search)
            )
        return Response(self.get_serializer(qs, many=True).data)

    def perform_create(self, serializer):
        site = serializer.save()
        record_audit_log(
            self.request.user,
            'SITE_CREATED',
            target_model='ConstructionSite',
            target_id=site.site_id,
            description=f"Registered site '{site.site_name}' ({site.site_code})",
            details={'site_name': site.site_name, 'site_code': site.site_code, 'city': site.city},
        )
        _invalidate_all_site_caches()

    def perform_update(self, serializer):
        site = serializer.save()
        record_audit_log(
            self.request.user,
            'SITE_UPDATED',
            target_model='ConstructionSite',
            target_id=site.site_id,
            description=f"Updated site '{site.site_name}' ({site.site_code})",
            details={'status': site.status},
        )
        _invalidate_all_site_caches()

    def destroy(self, request, *args, **kwargs):
        # Preserve historical data: deleting site endpoint deactivates safely unless explicitly forced empty
        site = self.get_object()
        site.status = 'Inactive'
        site.save(update_fields=['status', 'updated_at'])
        record_audit_log(
            request.user,
            'SITE_DEACTIVATED',
            target_model='ConstructionSite',
            target_id=site.site_id,
            description=f"Deactivated site '{site.site_name}' (historical records preserved)",
        )
        _invalidate_all_site_caches()
        return Response({
            'message': f"Site '{site.site_name}' deactivated safely. All historical records preserved.",
            'site': self.get_serializer(site).data,
        })

    @action(detail=True, methods=['post'])
    def deactivate(self, request, pk=None):
        site = self.get_object()
        target_status = 'Active' if site.status == 'Inactive' and request.data.get('activate') else 'Inactive'
        site.status = target_status
        site.save(update_fields=['status', 'updated_at'])
        record_audit_log(
            request.user,
            'SITE_DEACTIVATED' if target_status == 'Inactive' else 'SITE_UPDATED',
            target_model='ConstructionSite',
            target_id=site.site_id,
            description=f"Set site '{site.site_name}' status to {target_status}",
        )
        _invalidate_all_site_caches()
        return Response({
            'message': f"Site '{site.site_name}' is now {target_status}.",
            'site': self.get_serializer(site).data,
        })

    @action(detail=True, methods=['get'])
    def workers(self, request, pk=None):
        site = self.get_object()
        assignments = WorkerSiteAssignment.objects.select_related('worker', 'construction_site').filter(construction_site=site)
        return Response(WorkerSiteAssignmentSerializer(assignments, many=True).data)

    @action(detail=True, methods=['get'])
    def cameras(self, request, pk=None):
        site = self.get_object()
        cams = Camera.objects.select_related('construction_site').filter(
            Q(construction_site=site) | Q(construction_site__isnull=True, site_id__iexact=site.site_name)
        )
        return Response(CameraSerializer(cams, many=True).data)

    @action(detail=True, methods=['get'])
    def violations(self, request, pk=None):
        site = self.get_object()
        include_archived = request.query_params.get('include_archived') == 'true'
        qs = Violation.objects.select_related('worker', 'camera', 'construction_site').filter(site_filter_q(site))
        if not include_archived:
            qs = qs.filter(is_archived=False)
        return Response(ViolationSerializer(qs[:100], many=True).data)


class WorkerSiteAssignmentViewSet(viewsets.ModelViewSet):
    queryset = WorkerSiteAssignment.objects.select_related('worker', 'construction_site').all()
    serializer_class = WorkerSiteAssignmentSerializer
    permission_classes = [permissions.IsAdminUser]

    def list(self, request, *args, **kwargs):
        qs = self.get_queryset()
        worker_param = request.query_params.get('worker_id')
        site_param = request.query_params.get('site_id')
        status_param = request.query_params.get('status')
        if worker_param:
            if str(worker_param).isdigit():
                qs = qs.filter(worker_id=int(worker_param))
            else:
                qs = qs.filter(worker__worker_id=worker_param)
        if site_param and site_param != 'All':
            site_obj = resolve_site_from_param(site_param)
            if site_obj:
                qs = qs.filter(construction_site=site_obj)
        if status_param and status_param != 'All':
            qs = qs.filter(status=status_param)
        return Response(self.get_serializer(qs, many=True).data)

    def _resolve_worker_and_site(self, request):
        w_pk = request.data.get('worker') or request.data.get('worker_pk')
        w_code = request.data.get('worker_id')
        worker = None
        if w_pk:
            worker = Worker.objects.filter(pk=w_pk).first()
        elif w_code:
            worker = Worker.objects.filter(worker_id=str(w_code).strip()).first()

        s_param = request.data.get('construction_site') or request.data.get('site_id') or request.data.get('site_pk')
        site = resolve_site_from_param(s_param)
        return worker, site

    @action(detail=False, methods=['post'])
    def assign(self, request):
        worker, site = self._resolve_worker_and_site(request)
        if worker is None:
            return Response({'error': 'Registered worker not found.'}, status=404)
        if site is None:
            return Response({'error': 'Target construction site not found.'}, status=404)
        if site.status != 'Active':
            return Response({'error': f"Cannot assign worker to inactive site '{site.site_name}'."}, status=400)

        today = timezone.localdate()
        start_date_raw = request.data.get('start_date')
        start_date = today
        if start_date_raw:
            try:
                start_date = datetime.strptime(str(start_date_raw)[:10], '%Y-%m-%d').date()
            except ValueError:
                return Response({'error': 'Invalid start_date format (expected YYYY-MM-DD).'}, status=400)

        notes = sanitize_text(request.data.get('notes', ''), max_len=400)
        assigned_role = sanitize_text(request.data.get('assigned_role') or worker.role, max_len=80)

        with transaction.atomic():
            prior_active = WorkerSiteAssignment.objects.filter(worker=worker, status='Active').first()
            if prior_active and prior_active.construction_site_id == site.pk:
                return Response({
                    'message': f"Worker {worker.worker_id} is already actively assigned to {site.site_name}.",
                    'assignment': WorkerSiteAssignmentSerializer(prior_active).data,
                })

            action_type = 'WORKER_TRANSFERRED' if prior_active else 'WORKER_ASSIGNED'
            if prior_active:
                prior_active.status = 'Transferred'
                prior_active.end_date = today
                prior_active.save(update_fields=['status', 'end_date'])

            assignment = WorkerSiteAssignment.objects.create(
                worker=worker,
                construction_site=site,
                assigned_role=assigned_role,
                start_date=start_date,
                status='Active',
                notes=notes,
                assigned_by=request.user.username,
            )

        desc = (
            f"Transferred {worker.full_name} ({worker.worker_id}) from '{prior_active.construction_site.site_name}' to '{site.site_name}'"
            if prior_active
            else f"Assigned {worker.full_name} ({worker.worker_id}) to '{site.site_name}'"
        )
        record_audit_log(
            request.user,
            action_type,
            target_model='WorkerSiteAssignment',
            target_id=f"{worker.worker_id}->{site.site_id}",
            description=desc,
            details={'worker_id': worker.worker_id, 'site_id': site.site_id, 'site_name': site.site_name},
        )
        _invalidate_all_site_caches()
        return Response({
            'message': desc,
            'action': action_type,
            'assignment': WorkerSiteAssignmentSerializer(assignment).data,
        }, status=201)

    @action(detail=False, methods=['post'])
    def transfer(self, request):
        return self.assign(request)

    @action(detail=False, methods=['get'], url_path='worker-history')
    def worker_history(self, request):
        w_param = request.query_params.get('worker_id') or request.query_params.get('worker_pk')
        worker = None
        if w_param:
            if str(w_param).isdigit():
                worker = Worker.objects.filter(pk=int(w_param)).first()
            else:
                worker = Worker.objects.filter(worker_id=str(w_param).strip()).first()
        if worker is None:
            return Response({'error': 'Worker not found.'}, status=404)

        assignments = list(
            WorkerSiteAssignment.objects.select_related('construction_site').filter(worker=worker)
        )
        current = next((a for a in assignments if a.status == 'Active'), None)
        previous = [a for a in assignments if a.status != 'Active']
        violations = Violation.objects.select_related('construction_site', 'camera').filter(worker=worker, is_archived=False)[:50]
        attendances = Attendance.objects.select_related('construction_site', 'entry_camera', 'exit_camera').filter(worker=worker)[:50]

        return Response({
            'worker': WorkerSummarySerializer(worker).data,
            'current_assignment': WorkerSiteAssignmentSerializer(current).data if current else None,
            'previous_assignments': WorkerSiteAssignmentSerializer(previous, many=True).data,
            'violations': ViolationSerializer(violations, many=True).data,
            'attendances': AttendanceSerializer(attendances, many=True).data,
        })


class MonitoringSessionViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = MonitoringSession.objects.select_related('construction_site', 'camera', 'started_by').all()
    serializer_class = MonitoringSessionSerializer
    permission_classes = [permissions.IsAdminUser]

    @action(detail=False, methods=['post'])
    def start(self, request):
        site = resolve_site_from_param(request.data.get('site_id') or request.data.get('construction_site'))
        cam_id = request.data.get('camera_id')
        camera = Camera.objects.select_related('construction_site').filter(camera_id=str(cam_id).strip()).first() if cam_id else None
        if site is None and camera and camera.construction_site:
            site = camera.construction_site

        if site is not None and site.status != 'Active':
            return Response({'error': f"Cannot start monitoring on inactive site '{site.site_name}'."}, status=400)

        source_type = sanitize_text(request.data.get('source_type') or (camera.camera_type if camera else 'Laptop Webcam'), max_len=40)
        zone = sanitize_text(request.data.get('zone') or (camera.zone if camera else 'Zone 1'), max_len=80)

        # Close any prior Active monitoring session held by this admin so context stays unambiguous
        MonitoringSession.objects.filter(started_by=request.user, status='Active').update(
            status='Stopped',
            ended_at=timezone.now(),
        )

        session = MonitoringSession.objects.create(
            session_id=f"MON-{uuid.uuid4().hex[:8].upper()}",
            construction_site=site,
            site_id_snapshot=site.site_id if site else '',
            site_name_snapshot=site.site_name if site else '',
            camera=camera,
            camera_id_snapshot=camera.camera_id if camera else source_type.upper().replace(' ', '_'),
            zone=zone,
            source_type=source_type,
            status='Active',
            started_by=request.user,
        )
        if site is not None:
            site.last_monitoring_activity = timezone.now()
            site.save(update_fields=['last_monitoring_activity'])

        record_audit_log(
            request.user,
            'MONITORING_STARTED',
            target_model='MonitoringSession',
            target_id=session.session_id,
            description=f"Started {source_type} monitoring at '{session.site_name_snapshot or 'Default Site'}' ({zone})",
            details={'site_id': session.site_id_snapshot, 'camera_id': session.camera_id_snapshot, 'zone': zone},
        )
        return Response(MonitoringSessionSerializer(session).data, status=201)

    @action(detail=False, methods=['post'])
    def stop(self, request):
        sess_id = request.data.get('session_id')
        qs = MonitoringSession.objects.filter(status='Active')
        if sess_id:
            qs = qs.filter(session_id=sess_id)
        else:
            qs = qs.filter(started_by=request.user)

        stopped_sessions = []
        now = timezone.now()
        for sess in qs:
            sess.status = 'Stopped'
            sess.ended_at = now
            sess.save(update_fields=['status', 'ended_at'])
            stopped_sessions.append(sess)
            record_audit_log(
                request.user,
                'MONITORING_STOPPED',
                target_model='MonitoringSession',
                target_id=sess.session_id,
                description=f"Stopped monitoring session {sess.session_id} (frames={sess.frames_processed}, violations={sess.violations_detected})",
                details={
                    'frames_processed': sess.frames_processed,
                    'evaluated_ppe_observations': sess.evaluated_ppe_observations,
                    'compliant_ppe_observations': sess.compliant_ppe_observations,
                    'violations_detected': sess.violations_detected,
                },
            )
        return Response({
            'message': f"Stopped {len(stopped_sessions)} active monitoring session(s).",
            'sessions': MonitoringSessionSerializer(stopped_sessions, many=True).data,
        })


class PPESeverityRuleViewSet(viewsets.ModelViewSet):
    queryset = PPESeverityRule.objects.select_related('construction_site').all()
    serializer_class = PPESeverityRuleSerializer
    permission_classes = [permissions.IsAdminUser]

    def perform_create(self, serializer):
        rule = serializer.save()
        record_audit_log(
            self.request.user,
            'SEVERITY_RULE_UPDATED',
            target_model='PPESeverityRule',
            target_id=str(rule.pk),
            description=f"Configured severity rule {rule.violation_type} -> {rule.severity}",
        )

    def perform_update(self, serializer):
        rule = serializer.save()
        record_audit_log(
            self.request.user,
            'SEVERITY_RULE_UPDATED',
            target_model='PPESeverityRule',
            target_id=str(rule.pk),
            description=f"Updated severity rule {rule.violation_type} -> {rule.severity}",
        )


class AdminAuditLogViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = AdminAuditLog.objects.all().order_by('-timestamp')
    serializer_class = AdminAuditLogSerializer
    permission_classes = [permissions.IsAdminUser]

    def list(self, request, *args, **kwargs):
        qs = self.get_queryset()
        action_f = request.query_params.get('action')
        search = (request.query_params.get('search') or '').strip()
        if action_f and action_f != 'All':
            qs = qs.filter(action=action_f)
        if search:
            qs = qs.filter(
                Q(description__icontains=search)
                | Q(target_id__icontains=search)
                | Q(admin_username__icontains=search)
            )
        from .views import _paginate_if_requested
        return _paginate_if_requested(request, qs, AdminAuditLogSerializer, default_page_size=30)


@api_view(['GET'])
@permission_classes([permissions.IsAdminUser])
def site_analytics_view(request):
    """
    Real database-driven Site-Wise Violation Analytics, Compliance Percentage,
    8 Chart.js series, Multi-Site Comparison Table, and Repeat Offenders Ranking.
    """
    site_param = request.query_params.get('site_id', 'all')
    site_obj = resolve_site_from_param(site_param)
    date_from, date_to = _parse_date_bounds(request)

    vio_qs = Violation.objects.select_related('worker', 'camera', 'construction_site').filter(is_archived=False)
    att_qs = Attendance.objects.select_related('worker', 'construction_site', 'entry_camera').all()
    cam_qs = Camera.objects.filter(status='Active')

    if site_obj is not None:
        vio_qs = vio_qs.filter(site_filter_q(site_obj))
        att_qs = att_qs.filter(attendance_site_filter_q(site_obj))
        cam_qs = cam_qs.filter(Q(construction_site=site_obj) | Q(construction_site__isnull=True, site_id__iexact=site_obj.site_name))
        total_workers = WorkerSiteAssignment.objects.filter(construction_site=site_obj, status='Active').count()
        if total_workers == 0:
            # Count distinct identified workers recorded at this site if no formal assignment created yet
            total_workers = vio_qs.filter(worker__isnull=False).values('worker_id').distinct().count()
    else:
        total_workers = Worker.objects.filter(is_active=True).count()

    if date_from:
        start_dt = timezone.make_aware(datetime.combine(date_from, time.min))
        vio_qs = vio_qs.filter(timestamp__gte=start_dt)
        att_qs = att_qs.filter(date__gte=date_from)
    if date_to:
        end_dt = timezone.make_aware(datetime.combine(date_to, time.max))
        vio_qs = vio_qs.filter(timestamp__lte=end_dt)
        att_qs = att_qs.filter(date__lte=date_to)

    # Core analytics KPIs (all DB-backed)
    total_violations = vio_qs.count()
    open_violations = vio_qs.filter(status='Pending').count()
    resolved_violations = vio_qs.filter(status='Resolved').count()
    critical_violations = vio_qs.filter(severity='Critical').count()
    total_attendance = att_qs.count()
    active_sources = cam_qs.count()
    comp = compute_site_compliance_score(site_obj, date_from=date_from, date_to=date_to)

    # 1. Site-wise violation comparison across all registered sites
    all_sites = list(ConstructionSite.objects.all().order_by('site_name'))
    site_comparison_labels = []
    site_comparison_counts = []
    comparison_matrix = []
    for s in all_sites:
        s_vios = Violation.objects.filter(is_archived=False).filter(site_filter_q(s))
        if date_from:
            s_vios = s_vios.filter(timestamp__gte=timezone.make_aware(datetime.combine(date_from, time.min)))
        if date_to:
            s_vios = s_vios.filter(timestamp__lte=timezone.make_aware(datetime.combine(date_to, time.max)))
        s_total = s_vios.count()
        s_open = s_vios.filter(status='Pending').count()
        s_crit = s_vios.filter(severity='Critical').count()
        s_workers = WorkerSiteAssignment.objects.filter(construction_site=s, status='Active').count()
        s_comp = compute_site_compliance_score(s, date_from=date_from, date_to=date_to)
        site_comparison_labels.append(s.site_name)
        site_comparison_counts.append(s_total)
        comparison_matrix.append({
            'id': s.pk,
            'site_id': s.site_id,
            'site_code': s.site_code,
            'site_name': s.site_name,
            'status': s.status,
            'total_workers': s_workers,
            'total_violations': s_total,
            'open_violations': s_open,
            'critical_violations': s_crit,
            'compliance_score': s_comp['compliance_percentage'],
            'evaluated_observations': s_comp['evaluated_observations'],
        })

    # 2. PPE category-wise distribution
    cat_counts = dict(vio_qs.values('violation_type').annotate(c=Count('id')).values_list('violation_type', 'c'))
    cat_labels = ['Helmet Missing', 'Safety Vest Missing', 'Gloves Missing', 'Boots Missing', 'Fire Hazard', 'Restricted Area', 'Unrecognized Intruder']
    ppe_category_distribution = {
        'labels': cat_labels,
        'data': [cat_counts.get(k, 0) for k in cat_labels],
    }

    # 3. Daily trend (last 14 days)
    today = timezone.localdate()
    daily_start = date_from or (today - timedelta(days=13))
    daily_end = date_to or today
    daily_map = {
        row['day'].strftime('%Y-%m-%d'): row['count']
        for row in vio_qs.filter(timestamp__date__gte=daily_start, timestamp__date__lte=daily_end)
        .annotate(day=TruncDate('timestamp'))
        .values('day')
        .annotate(count=Count('id'))
        if row['day']
    }
    day_span = min(31, max(1, (daily_end - daily_start).days + 1))
    daily_labels = [(daily_start + timedelta(days=i)).strftime('%Y-%m-%d') for i in range(day_span)]
    daily_trends = {
        'labels': daily_labels,
        'data': [daily_map.get(d, 0) for d in daily_labels],
    }

    # 4. Weekly trends
    weekly_rows = (
        vio_qs.annotate(wk=TruncWeek('timestamp'))
        .values('wk')
        .annotate(count=Count('id'))
        .order_by('wk')
    )
    weekly_trends = {
        'labels': [r['wk'].strftime('%Y-%m-%d') for r in weekly_rows if r['wk']],
        'data': [r['count'] for r in weekly_rows if r['wk']],
    }

    # 5. Monthly trends
    monthly_rows = (
        vio_qs.annotate(mo=TruncMonth('timestamp'))
        .values('mo')
        .annotate(count=Count('id'))
        .order_by('mo')
    )
    monthly_trends = {
        'labels': [r['mo'].strftime('%Y-%m') for r in monthly_rows if r['mo']],
        'data': [r['count'] for r in monthly_rows if r['mo']],
    }

    # 6. Severity distribution
    sev_counts = dict(vio_qs.values('severity').annotate(c=Count('id')).values_list('severity', 'c'))
    sev_labels = ['Low', 'Medium', 'High', 'Critical']
    severity_distribution = {
        'labels': sev_labels,
        'data': [sev_counts.get(k, 0) for k in sev_labels],
    }

    # 7. Worker-wise repeat violations (strictly registered workers; UNKNOWN remains separate)
    ident_vios = vio_qs.filter(worker__isnull=False).select_related('worker', 'construction_site')
    worker_buckets = {}
    for v in ident_vios:
        wid = v.worker.worker_id
        bucket = worker_buckets.setdefault(wid, {
            'worker_pk': v.worker_id,
            'worker_id': wid,
            'full_name': v.worker.full_name,
            'total_violations': 0,
            'categories': Counter(),
            'severities': Counter(),
            'recent_violation_date': None,
            'history': [],
        })
        bucket['total_violations'] += 1
        bucket['categories'][v.violation_type] += 1
        bucket['severities'][v.severity] += 1
        if bucket['recent_violation_date'] is None or v.timestamp > bucket['recent_violation_date']:
            bucket['recent_violation_date'] = v.timestamp
        if len(bucket['history']) < 10:
            bucket['history'].append({
                'violation_id': v.violation_id,
                'violation_type': v.violation_type,
                'severity': v.severity,
                'site_name': v.site_name_snapshot or v.site_id or '-',
                'zone': v.zone or '-',
                'timestamp': v.timestamp.isoformat() if v.timestamp else None,
                'review_status': v.review_status,
            })

    # Attach current assigned site cleanly
    active_assignments = {
        a.worker.worker_id: a.construction_site.site_name
        for a in WorkerSiteAssignment.objects.select_related('worker', 'construction_site').filter(status='Active')
    }
    repeat_offenders = []
    for wid, b in sorted(worker_buckets.items(), key=lambda kv: kv[1]['total_violations'], reverse=True):
        top_cat = b['categories'].most_common(1)[0][0] if b['categories'] else '-'
        repeat_offenders.append({
            'worker_pk': b['worker_pk'],
            'worker_id': wid,
            'full_name': b['full_name'],
            'total_violations': b['total_violations'],
            'most_frequent_category': top_cat,
            'recent_violation_date': b['recent_violation_date'].isoformat() if b['recent_violation_date'] else None,
            'current_assigned_site': active_assignments.get(wid, 'Unassigned'),
            'severity_distribution': dict(b['severities']),
            'history': b['history'],
        })

    unidentified_violations_count = vio_qs.filter(worker__isnull=True).count()
    repeat_offender_chart = {
        'labels': [r['full_name'] for r in repeat_offenders[:8]],
        'data': [r['total_violations'] for r in repeat_offenders[:8]],
    }

    # 8. Attendance overview (Present vs Completed vs Face vs Manual)
    att_status_counts = dict(att_qs.values('status').annotate(c=Count('id')).values_list('status', 'c'))
    att_mode_counts = dict(att_qs.values('attendance_mode').annotate(c=Count('id')).values_list('attendance_mode', 'c'))
    attendance_overview = {
        'labels': ['Active (Present)', 'Completed Shifts', 'Face Recognition', 'Manual Entry'],
        'data': [
            att_status_counts.get('Present', 0),
            att_status_counts.get('Completed', 0),
            att_mode_counts.get('FACE_RECOGNITION', 0),
            att_mode_counts.get('Manual', 0),
        ],
    }

    return Response({
        'selected_site': {
            'id': site_obj.pk,
            'site_id': site_obj.site_id,
            'site_code': site_obj.site_code,
            'site_name': site_obj.site_name,
            'status': site_obj.status,
        } if site_obj else None,
        'summary': {
            'total_workers': total_workers,
            'total_attendance': total_attendance,
            'total_violations': total_violations,
            'open_violations': open_violations,
            'resolved_violations': resolved_violations,
            'critical_violations': critical_violations,
            'compliance_percentage': comp['compliance_percentage'],
            'compliant_observations': comp['compliant_observations'],
            'evaluated_observations': comp['evaluated_observations'],
            'active_monitoring_sources': active_sources,
            'unidentified_violations_count': unidentified_violations_count,
        },
        'charts': {
            'site_comparison': {'labels': site_comparison_labels, 'data': site_comparison_counts},
            'ppe_category_distribution': ppe_category_distribution,
            'daily_trends': daily_trends,
            'weekly_trends': weekly_trends,
            'monthly_trends': monthly_trends,
            'severity_distribution': severity_distribution,
            'repeat_offender_chart': repeat_offender_chart,
            'attendance_overview': attendance_overview,
        },
        'comparison_matrix': comparison_matrix,
        'repeat_offenders': repeat_offenders,
    })
