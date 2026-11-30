import os
from django.contrib import admin
from django.db import connection
from django.urls import path, include, re_path
from django.conf import settings
from django.http import JsonResponse
from django.shortcuts import redirect
from django.views.static import serve
from rest_framework import permissions, status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import (
    TokenObtainPairView,
    TokenRefreshView,
)


class SafeVisionTokenObtainPairSerializer(TokenObtainPairSerializer):
    """Restricts portal JWT issuance to active staff/admin accounts."""

    def validate(self, attrs):
        data = super().validate(attrs)
        if not self.user.is_active or not self.user.is_staff:
            raise AuthenticationFailed('Administrator privileges are required to access SafeVision.')
        return data


class SafeVisionTokenObtainPairView(TokenObtainPairView):
    serializer_class = SafeVisionTokenObtainPairSerializer
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'login'


class SafeVisionTokenRefreshView(TokenRefreshView):
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'login'


@api_view(['POST'])
@permission_classes([permissions.IsAuthenticated])
def token_logout_view(request):
    """Blacklists the submitted refresh token on logout."""
    refresh_token = request.data.get('refresh')
    if refresh_token:
        try:
            token = RefreshToken(refresh_token)
            token.blacklist()
        except Exception:
            pass
    return Response({'message': 'Logged out securely.'}, status=status.HTTP_200_OK)


def health_check(request):
    """Lightweight healthcheck endpoint for Render, load balancers & monitoring."""
    db_ok = True
    try:
        connection.ensure_connection()
    except Exception:
        db_ok = False

    ai_ready = False
    ai_model = None
    ai_runtime = None
    worker_status = {'mode': 'unknown', 'status': 'UNKNOWN'}
    try:
        from api.views import processor
        from api.job_runner import get_worker_backend_status
        sys_st = processor.get_system_status()
        ai_ready = (sys_st.get('yolov8') == 'ONLINE' and sys_st.get('arcface') == 'ONLINE')
        ai_model = getattr(processor.detector, 'model_name', None)
        ai_runtime = getattr(processor.detector, 'runtime', None)
        worker_status = get_worker_backend_status()
    except Exception:
        ai_ready = False

    code = 200 if db_ok else 503
    return JsonResponse({
        'status': 'ok' if db_ok else 'degraded',
        'service': 'SafeVision API',
        'database': db_ok,
        'ai_ready': ai_ready,
        'ai_model': ai_model,
        'ai_runtime': ai_runtime,
        'background_worker': worker_status,
    }, status=code)


def root_handler(request, path=''):
    frontend_url = os.environ.get('FRONTEND_URL')
    if frontend_url:
        return redirect(f"{frontend_url.rstrip('/')}/{path}")
    if settings.DEBUG:
        return redirect(f"http://localhost:3000/{path}")
    return JsonResponse({'status': 'ok', 'service': 'SafeVision API'})


urlpatterns = [
    path('admin/', admin.site.urls),
    path('api/health/', health_check, name='health_check'),
    path('api/auth/token/', SafeVisionTokenObtainPairView.as_view(), name='token_obtain_pair'),
    path('api/auth/token/refresh/', SafeVisionTokenRefreshView.as_view(), name='token_refresh'),
    path('api/auth/logout/', token_logout_view, name='token_logout'),
    path('api/', include('api.urls')),
    re_path(r'^media/(?P<path>.*)$', serve, {'document_root': settings.MEDIA_ROOT}),
    re_path(r'^(?P<path>.*)$', root_handler),
]
