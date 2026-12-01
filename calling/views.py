import uuid
from datetime import timedelta

from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import AccessToken

from django.conf import settings
from django.db.models import Q
from django.utils import timezone

from .models import CallLog, CallParticipant, CallRoom, CallSignal, PlatformCallSettings
from .services import get_effective_call_permissions


def serialize_user_summary(user):
    profile = getattr(user, 'profile', None)
    return {
        'id': user.id,
        'username': user.username,
        'name': user.get_full_name() or user.username,
        'email': user.email,
        'is_staff': user.is_staff,
        'is_superuser': user.is_superuser,
        'avatar_url': profile.avatar_url if profile else '',
    }


def serialize_call_settings(cfg):
    return {
        'calling_enabled': cfg.calling_enabled,
        'max_participants': min(cfg.max_participants, 10),
        'max_call_duration_minutes': cfg.max_call_duration_minutes,
        'allow_audio_calls': cfg.allow_audio_calls,
        'allow_video_calls': cfg.allow_video_calls,
        'allow_screen_share': cfg.allow_screen_share,
        'allow_in_call_chat': cfg.allow_in_call_chat,
        'allow_waiting_room': cfg.allow_waiting_room,
        'updated_at': cfg.updated_at.isoformat() if cfg.updated_at else None,
    }


class CallingSessionTokenAPIView(APIView):
    """
    GET /api/v1/calling/token/
    Issues a Django SimpleJWT access token (signed with settings.SECRET_KEY)
    and live server-computed calling permissions for the logged-in user.
    Supports both Django session cookies and Bearer SimpleJWT authentication.
    """

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        user = request.user
        perms = get_effective_call_permissions(user)

        token = AccessToken.for_user(user)
        token['username'] = user.username
        token['name'] = user.get_full_name() or user.username
        token['email'] = user.email
        token['role'] = perms['role']
        token['is_staff'] = bool(user.is_staff)
        token['is_superuser'] = bool(user.is_superuser)

        return Response(
            {
                'token': str(token),
                'user': serialize_user_summary(user),
                'permissions': perms,
                'webrtc_server_url': getattr(settings, 'WEBRTC_SERVER_URL', 'http://localhost:4000'),
            },
            status=status.HTTP_200_OK,
        )


class CallingPermissionsAPIView(APIView):
    """
    GET /api/v1/calling/permissions/
    Returns live server-enforced calling permissions for the authenticated user.
    Used by both the frontend UI and the Node signaling/media server.
    """

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        user = request.user
        perms = get_effective_call_permissions(user)
        return Response(
            {
                'user': serialize_user_summary(user),
                'permissions': perms,
            },
            status=status.HTTP_200_OK,
        )


class CallingSettingsAPIView(APIView):
    """
    GET /api/v1/calling/settings/
    Returns current platform-wide calling settings.
    Accepts either an authenticated user or the shared X-Internal-Secret from Node.
    """

    permission_classes = [permissions.AllowAny]

    def get(self, request):
        internal_secret = getattr(settings, 'INTERNAL_CALLING_SECRET', '')
        provided_secret = request.headers.get('X-Internal-Secret', '')

        is_internal = bool(internal_secret and provided_secret == internal_secret)
        if not is_internal and not (request.user and request.user.is_authenticated):
            return Response(
                {'error': 'Authentication credentials were not provided.'},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        cfg = PlatformCallSettings.get_solo()
        return Response({'settings': serialize_call_settings(cfg)}, status=status.HTTP_200_OK)


class MyCallLogsAPIView(APIView):
    """
    GET /api/v1/calling/logs/
    Returns the authenticated user's own call history (outgoing + incoming).
    """

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        logs = (
            CallLog.objects.filter(Q(caller=request.user) | Q(receiver=request.user))
            .select_related('caller', 'receiver', 'room')
            .order_by('-started_at')[:50]
        )

        items = []
        for log in logs:
            items.append(
                {
                    'id': log.id,
                    'room_code': log.room.room_code if log.room else '',
                    'caller_id': log.caller_id,
                    'caller_username': log.caller.username,
                    'caller_name': log.caller.get_full_name() or log.caller.username,
                    'receiver_id': log.receiver_id,
                    'receiver_username': log.receiver.username if log.receiver else None,
                    'receiver_name': (
                        (log.receiver.get_full_name() or log.receiver.username)
                        if log.receiver
                        else 'Group Call'
                    ),
                    'call_type': log.call_type,
                    'status': log.status,
                    'started_at': log.started_at.isoformat() if log.started_at else None,
                    'answered_at': log.answered_at.isoformat() if log.answered_at else None,
                    'ended_at': log.ended_at.isoformat() if log.ended_at else None,
                    'duration_seconds': log.duration_seconds,
                    'direction': 'outgoing' if log.caller_id == request.user.id else 'incoming',
                }
            )

        return Response({'logs': items}, status=status.HTTP_200_OK)


def _prune_stale_room_state(room):
    """Remove inactive peers (>25s without heartbeat) and old signaling messages (>5m)."""
    now = timezone.now()
    CallParticipant.objects.filter(room=room, last_seen__lt=now - timedelta(seconds=25)).delete()
    CallSignal.objects.filter(room=room, created_at__lt=now - timedelta(minutes=5)).delete()


def _serialize_participants(room):
    return [
        {
            'peer_id': p.peer_id,
            'user_id': p.user_id,
            'username': p.user.username,
            'display_name': p.display_name,
            'mic_on': p.mic_on,
            'cam_on': p.cam_on,
            'screen_on': p.screen_on,
            'hand_raised': p.hand_raised,
            'is_host': p.user_id == room.host_id,
        }
        for p in CallParticipant.objects.filter(room=room).select_related('user')
    ]


class CallRoomSignalAPIView(APIView):
    """
    GET/POST /api/v1/calling/rooms/<str:room_code>/signal/
    Database-backed WebRTC signaling & peer presence (works across multi-worker Gunicorn).
    """

    permission_classes = [permissions.IsAuthenticated]

    def _check_access(self, user):
        perms = get_effective_call_permissions(user)
        if not perms['can_call']:
            reason = perms.get('block_reason') or (
                'Calling is currently disabled by platform administrators.'
                if not perms['calling_enabled']
                else 'You do not have permission to join calls.'
            )
            return perms, Response({'error': reason, 'permissions': perms}, status=status.HTTP_403_FORBIDDEN)
        return perms, None

    def get(self, request, room_code):
        perms, denied = self._check_access(request.user)
        if denied:
            return denied

        peer_id = (request.query_params.get('peer_id') or '').strip()
        try:
            after_id = int(request.query_params.get('after_id') or 0)
        except (TypeError, ValueError):
            after_id = 0

        room = CallRoom.objects.filter(room_code=room_code).first()
        if not room:
            return Response(
                {
                    'peers': [],
                    'signals': [],
                    'last_signal_id': after_id,
                    'permissions': perms,
                    'room': {'room_code': room_code, 'is_locked': False, 'max_participants': perms['max_participants']},
                },
                status=status.HTTP_200_OK,
            )

        _prune_stale_room_state(room)
        if peer_id:
            CallParticipant.objects.filter(room=room, peer_id=peer_id, user=request.user).update(
                last_seen=timezone.now()
            )

        sig_qs = (
            CallSignal.objects.filter(room=room, id__gt=after_id)
            .filter(Q(to_peer=peer_id) | Q(to_peer=''))
            .exclude(from_peer=peer_id)
            .order_by('id')[:100]
        )
        signals = [
            {
                'id': s.id,
                'from_peer': s.from_peer,
                'to_peer': s.to_peer,
                'type': s.signal_type,
                'payload': s.payload or {},
            }
            for s in sig_qs
        ]
        last_signal_id = signals[-1]['id'] if signals else after_id

        return Response(
            {
                'peers': _serialize_participants(room),
                'signals': signals,
                'last_signal_id': last_signal_id,
                'permissions': perms,
                'room': {
                    'room_code': room.room_code,
                    'is_locked': room.is_locked,
                    'max_participants': min(room.max_participants, perms['max_participants']),
                    'host_id': room.host_id,
                },
            },
            status=status.HTTP_200_OK,
        )

    def post(self, request, room_code):
        perms, denied = self._check_access(request.user)
        if denied:
            return denied

        data = request.data if isinstance(request.data, dict) else {}
        action = (data.get('action') or '').strip().lower()
        peer_id = (data.get('peer_id') or '').strip()

        if action == 'join':
            peer_id = peer_id or f'p_{request.user.id}_{uuid.uuid4().hex[:8]}'
            display_name = (
                (data.get('display_name') or '').strip()
                or request.user.get_full_name()
                or request.user.username
            )[:120]
            room, created = CallRoom.objects.get_or_create(
                room_code=room_code[:64],
                defaults={
                    'title': (data.get('title') or room_code)[:200],
                    'host': request.user,
                    'call_kind': 'one_to_one',
                    'media_type': 'video' if perms['allow_video_calls'] else 'audio',
                    'max_participants': perms['max_participants'],
                },
            )
            if not created and not room.is_active:
                room.is_active = True
                room.ended_at = None
                room.ended_by = None
                room.save(update_fields=['is_active', 'ended_at', 'ended_by'])

            if room.is_locked and request.user.id != room.host_id and not request.user.is_staff:
                return Response({'error': 'This meeting room is locked by the host.'}, status=status.HTTP_403_FORBIDDEN)

            _prune_stale_room_state(room)
            cap = min(room.max_participants, perms['max_participants'])
            active_count = CallParticipant.objects.filter(room=room).exclude(peer_id=peer_id).count()
            if active_count >= cap:
                return Response(
                    {'error': f'Room is full ({cap} participants max).'},
                    status=status.HTTP_409_CONFLICT,
                )

            CallParticipant.objects.update_or_create(
                room=room,
                peer_id=peer_id,
                defaults={
                    'user': request.user,
                    'display_name': display_name,
                    'mic_on': bool(data.get('mic_on', True)) and perms['allow_audio_calls'],
                    'cam_on': bool(data.get('cam_on', True)) and perms['allow_video_calls'],
                    'screen_on': False,
                    'hand_raised': False,
                },
            )

            if not CallLog.objects.filter(room=room, caller=request.user, status='active').exists():
                CallLog.objects.create(
                    room=room,
                    caller=request.user,
                    call_type='video' if perms['allow_video_calls'] else 'audio',
                    status='active',
                    answered_at=timezone.now(),
                )

            join_sig = CallSignal.objects.create(
                room=room,
                from_peer=peer_id,
                to_peer='',
                signal_type='join',
                payload={'display_name': display_name, 'user_id': request.user.id},
            )

            ice_servers = [{'urls': ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302']}]
            return Response(
                {
                    'peer_id': peer_id,
                    'peers': _serialize_participants(room),
                    'last_signal_id': join_sig.id,
                    'permissions': perms,
                    'ice_servers': ice_servers,
                    'room': {
                        'room_code': room.room_code,
                        'is_locked': room.is_locked,
                        'max_participants': cap,
                        'host_id': room.host_id,
                    },
                },
                status=status.HTTP_200_OK,
            )

        room = CallRoom.objects.filter(room_code=room_code[:64]).first()
        if not room:
            return Response({'error': 'Room not found.'}, status=status.HTTP_404_NOT_FOUND)

        if action == 'signal':
            if not peer_id:
                return Response({'error': 'peer_id is required.'}, status=status.HTTP_400_BAD_REQUEST)
            sig_type = (data.get('type') or '').strip().lower()
            if sig_type not in ('offer', 'answer', 'ice', 'state', 'chat'):
                return Response({'error': 'Invalid signal type.'}, status=status.HTTP_400_BAD_REQUEST)

            payload = data.get('payload') if isinstance(data.get('payload'), dict) else {}
            to_peer = (data.get('to_peer') or '').strip()

            if sig_type == 'chat' and not perms['allow_in_call_chat']:
                return Response({'error': 'In-call chat is disabled by admin.'}, status=status.HTTP_403_FORBIDDEN)

            if sig_type == 'state':
                if payload.get('screen_on') and not perms['can_screen_share']:
                    return Response({'error': 'Screen sharing is not allowed for your account.'}, status=status.HTTP_403_FORBIDDEN)
                CallParticipant.objects.filter(room=room, peer_id=peer_id, user=request.user).update(
                    mic_on=bool(payload.get('mic_on', True)) and perms['allow_audio_calls'],
                    cam_on=bool(payload.get('cam_on', True)) and perms['allow_video_calls'],
                    screen_on=bool(payload.get('screen_on', False)) and perms['can_screen_share'],
                    hand_raised=bool(payload.get('hand_raised', False)),
                    last_seen=timezone.now(),
                )

            if sig_type == 'chat':
                text = str(payload.get('text', '')).strip()[:1000]
                if not text:
                    return Response({'error': 'Chat message cannot be empty.'}, status=status.HTTP_400_BAD_REQUEST)
                payload = {
                    'text': text,
                    'sender': request.user.get_full_name() or request.user.username,
                    'username': request.user.username,
                }

            sig = CallSignal.objects.create(
                room=room,
                from_peer=peer_id,
                to_peer=to_peer,
                signal_type=sig_type,
                payload=payload,
            )
            return Response({'ok': True, 'signal_id': sig.id}, status=status.HTTP_200_OK)

        if action == 'leave':
            if peer_id:
                CallParticipant.objects.filter(room=room, peer_id=peer_id, user=request.user).delete()
                CallSignal.objects.create(
                    room=room,
                    from_peer=peer_id,
                    to_peer='',
                    signal_type='leave',
                    payload={'user_id': request.user.id},
                )
            for log in CallLog.objects.filter(room=room, caller=request.user, status='active'):
                log.finalize('completed')
            if not CallParticipant.objects.filter(room=room).exists():
                room.is_active = False
                room.ended_at = timezone.now()
                room.save(update_fields=['is_active', 'ended_at'])
            return Response({'ok': True}, status=status.HTTP_200_OK)

        return Response({'error': 'Unsupported action.'}, status=status.HTTP_400_BAD_REQUEST)
