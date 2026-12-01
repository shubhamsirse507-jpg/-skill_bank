from django.urls import path

from .views import (
    CallingPermissionsAPIView,
    CallingSessionTokenAPIView,
    CallingSettingsAPIView,
    CallRoomSignalAPIView,
    MyCallLogsAPIView,
)

app_name = 'calling'

urlpatterns = [
    path('token/', CallingSessionTokenAPIView.as_view(), name='calling_token'),
    path('permissions/', CallingPermissionsAPIView.as_view(), name='calling_permissions'),
    path('settings/', CallingSettingsAPIView.as_view(), name='calling_settings'),
    path('logs/', MyCallLogsAPIView.as_view(), name='calling_logs'),
    path('rooms/<str:room_code>/signal/', CallRoomSignalAPIView.as_view(), name='calling_room_signal'),
]
