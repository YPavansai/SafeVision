import os
from datetime import datetime, time
from django.conf import settings
from django.db.models import Q, Sum
from django.utils import timezone
from .models import (
    AdminAuditLog,
    ConstructionSite,
    MonitoringSession,
    PPESeverityRule,
    Violation,
    ViolationEvidence,
)

DEFAULT_SEVERITY_MAP = {
    'Helmet Missing': 'Critical',
    'Fire Hazard': 'Critical',
    'Restricted Area': 'Critical',
    'Safety Vest Missing': 'High',
    'Unrecognized Intruder': 'High',
    'Gloves Missing': 'Medium',
    'Boots Missing': 'Medium',
}


def record_audit_log(admin_user, action, target_model='', target_id='', description='', details=None):
    """Records an immutable administrator action entry in AdminAuditLog."""
    username = getattr(admin_user, 'username', '') if admin_user else ''
    return AdminAuditLog.objects.create(
        action=action,
        target_model=str(target_model)[:60],
        target_id=str(target_id)[:80],
        description=str(description),
        details=details or {},
        admin_user=admin_user if getattr(admin_user, 'is_authenticated', False) else None,
        admin_username=username or 'system',
    )


def resolve_site_from_param(site_param):
    """Resolves a ConstructionSite by numeric PK, site_id, site_code, or exact site_name."""
    if site_param in (None, '', 'all', 'All', 'ALL'):
        return None
    val = str(site_param).strip()
    if val.isdigit():
        site = ConstructionSite.objects.filter(pk=int(val)).first()
        if site:
            return site
    return ConstructionSite.objects.filter(
        Q(site_id__iexact=val) | Q(site_code__iexact=val) | Q(site_name__iexact=val)
    ).first()


def site_filter_q(site_obj, raw_site_param=''):
    """Returns a strict Q filter matching records belonging to site_obj (including legacy unlinked rows)."""
    if site_obj is not None:
        return Q(construction_site=site_obj) | (
            Q(construction_site__isnull=True)
            & (Q(site_id__iexact=site_obj.site_id) | Q(site_id__iexact=site_obj.site_name))
        )
    if raw_site_param and raw_site_param not in ('all', 'All', 'ALL'):
        return Q(site_id__iexact=raw_site_param) | Q(site_name_snapshot__iexact=raw_site_param)
    return Q()


def attendance_site_filter_q(site_obj, raw_site_param=''):
    """Returns a strict Q filter matching Attendance rows for site_obj."""
    if site_obj is not None:
        return Q(construction_site=site_obj) | (
            Q(construction_site__isnull=True)
            & (
                Q(site_id_snapshot__iexact=site_obj.site_id)
                | Q(site_name_snapshot__iexact=site_obj.site_name)
                | Q(entry_camera__construction_site=site_obj)
            )
        )
    if raw_site_param and raw_site_param not in ('all', 'All', 'ALL'):
        return Q(site_id_snapshot__iexact=raw_site_param) | Q(site_name_snapshot__iexact=raw_site_param)
    return Q()


def resolve_configured_severity(violation_type, construction_site=None):
    """Resolves deterministic severity from site-specific rule -> global rule -> domain default."""
    if construction_site is not None:
        site_rule = PPESeverityRule.objects.filter(
            violation_type=violation_type,
            construction_site=construction_site,
            is_active=True,
        ).first()
        if site_rule:
            return site_rule.severity

    global_rule = PPESeverityRule.objects.filter(
        violation_type=violation_type,
        construction_site__isnull=True,
        is_active=True,
    ).first()
    if global_rule:
        return global_rule.severity

    return DEFAULT_SEVERITY_MAP.get(violation_type, 'High')


def compute_site_compliance_score(site_obj=None, date_from=None, date_to=None):
    """
    Computes PPE Compliance Percentage = (Compliant Evaluated PPE Observations / Total Evaluated PPE Observations) * 100.
    Strictly excludes UNKNOWN / unevaluated observations.
    Uses MonitoringSession observation tallies + non-session Violation ppe_evaluation_snapshot events.
    """
    sess_qs = MonitoringSession.objects.all()
    vio_qs = Violation.objects.filter(is_archived=False).exclude(review_status__in=['False Positive', 'Rejected'])

    if site_obj is not None:
        sess_qs = sess_qs.filter(
            Q(construction_site=site_obj) | Q(construction_site__isnull=True, site_id_snapshot__iexact=site_obj.site_id)
        )
        vio_qs = vio_qs.filter(site_filter_q(site_obj))

    if date_from:
        start_dt = timezone.make_aware(datetime.combine(date_from, time.min)) if timezone.is_naive(datetime.combine(date_from, time.min)) else datetime.combine(date_from, time.min)
        sess_qs = sess_qs.filter(started_at__gte=start_dt)
        vio_qs = vio_qs.filter(timestamp__gte=start_dt)
    if date_to:
        end_dt = timezone.make_aware(datetime.combine(date_to, time.max)) if timezone.is_naive(datetime.combine(date_to, time.max)) else datetime.combine(date_to, time.max)
        sess_qs = sess_qs.filter(started_at__lte=end_dt)
        vio_qs = vio_qs.filter(timestamp__lte=end_dt)

    agg = sess_qs.aggregate(
        total_eval=Sum('evaluated_ppe_observations'),
        total_comp=Sum('compliant_ppe_observations'),
    )
    evaluated = int(agg['total_eval'] or 0)
    compliant = int(agg['total_comp'] or 0)

    # Include evaluated PPE snapshots on standalone image/API violations not tied to a MonitoringSession
    standalone_vios = vio_qs.filter(monitoring_session__isnull=True)
    for v in standalone_vios.only('ppe_evaluation_snapshot'):
        snap = v.ppe_evaluation_snapshot
        if isinstance(snap, dict) and snap:
            for item in snap.values():
                disp = item.get('display_status') if isinstance(item, dict) else str(item)
                if disp == 'PRESENT':
                    evaluated += 1
                    compliant += 1
                elif disp == 'MISSING':
                    evaluated += 1
        else:
            # Violation itself represents a confirmed non-compliant PPE observation
            evaluated += 1

    if evaluated > 0:
        pct = round(max(0.0, min(100.0, (compliant / evaluated) * 100.0)), 1)
        return {
            'compliance_percentage': pct,
            'compliant_observations': compliant,
            'evaluated_observations': evaluated,
            'method': 'evaluated_observations',
        }

    return {
        'compliance_percentage': 100.0,
        'compliant_observations': 0,
        'evaluated_observations': 0,
        'method': 'no_observations',
    }


def safe_delete_unreferenced_evidence(candidate_paths):
    """
    Deletes evidence image files from disk ONLY if no remaining Violation (even archived)
    or ViolationEvidence record references that path.
    """
    deleted_files = []
    for rel_path in set(p for p in candidate_paths if p):
        still_used_vio = Violation.objects.filter(
            Q(evidence_image_path=rel_path) | Q(snapshot=rel_path)
        ).exists()
        still_used_ev = ViolationEvidence.objects.filter(file_path=rel_path).exists()
        if still_used_vio or still_used_ev:
            continue

        clean = rel_path.lstrip('/')
        media_prefix = settings.MEDIA_URL.lstrip('/')
        if clean.startswith(media_prefix):
            clean = clean[len(media_prefix):]
        abs_path = os.path.abspath(os.path.join(settings.MEDIA_ROOT, clean))
        media_root_abs = os.path.abspath(settings.MEDIA_ROOT)
        if abs_path.startswith(media_root_abs) and os.path.isfile(abs_path):
            try:
                os.remove(abs_path)
                deleted_files.append(rel_path)
            except OSError:
                pass
    return deleted_files
