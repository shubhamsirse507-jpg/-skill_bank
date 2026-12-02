"""Tests for Skill-Verse /api/v1/coach/ integration with detached SkillGPT."""

from __future__ import annotations

import json
import urllib.error
from unittest.mock import MagicMock, patch

from django.contrib.auth.models import User
from django.test import override_settings
from rest_framework import status
from rest_framework.test import APITestCase


class SkillCoachAPITests(APITestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='coach_tester',
            email='coach_tester@example.com',
            password='StrongPassword123!',
        )

    def test_coach_requires_authentication(self) -> None:
        resp = self.client.post(
            '/api/v1/coach/',
            {'task': 'assess_level', 'skill': 'Python', 'input': 'I know loops'},
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_coach_rejects_invalid_task(self) -> None:
        self.client.force_authenticate(user=self.user)
        resp = self.client.post(
            '/api/v1/coach/',
            {'task': 'unknown_task', 'skill': 'Python', 'input': 'I know loops'},
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)

    @override_settings(SKILLGPT_API_KEY='bridge-secret', SKILLGPT_BASE_URL='http://127.0.0.1:8100')
    @patch('api.skillgpt_client.urllib.request.urlopen')
    def test_coach_forwards_request_and_api_key(self, mock_urlopen: MagicMock) -> None:
        fake_resp = MagicMock()
        fake_resp.read.return_value = json.dumps(
            {
                'status': 'ok',
                'model_ready': True,
                'task': 'create_roadmap',
                'skill': 'Python',
                'output': 'Week 1: basics.',
            }
        ).encode('utf-8')
        mock_urlopen.return_value.__enter__.return_value = fake_resp

        self.client.force_authenticate(user=self.user)
        resp = self.client.post(
            '/api/v1/coach/',
            {
                'task': 'create_roadmap',
                'skill': 'Python',
                'input': 'Learn backend APIs',
                'max_tokens': 64,
            },
            format='json',
        )

        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertTrue(resp.data['available'])
        self.assertTrue(resp.data['model_ready'])
        self.assertEqual(resp.data['output'], 'Week 1: basics.')

        sent_req = mock_urlopen.call_args[0][0]
        self.assertEqual(sent_req.get_header('X-api-key'), 'bridge-secret')

    @patch('api.skillgpt_client.urllib.request.urlopen')
    def test_coach_returns_503_gracefully_when_service_offline(self, mock_urlopen: MagicMock) -> None:
        mock_urlopen.side_effect = urllib.error.URLError('connection refused')
        self.client.force_authenticate(user=self.user)

        resp = self.client.post(
            '/api/v1/coach/',
            {'task': 'teach_concept', 'skill': 'Python', 'input': 'Explain decorators'},
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertFalse(resp.data['available'])
        self.assertFalse(resp.data['model_ready'])

    @patch('api.skillgpt_client.urllib.request.urlopen')
    def test_coach_health_endpoint(self, mock_urlopen: MagicMock) -> None:
        fake_resp = MagicMock()
        fake_resp.read.return_value = json.dumps(
            {'ok': True, 'env': 'development', 'version': '0.1.0', 'model_ready': False}
        ).encode('utf-8')
        mock_urlopen.return_value.__enter__.return_value = fake_resp

        self.client.force_authenticate(user=self.user)
        resp = self.client.get('/api/v1/coach/')
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertTrue(resp.data['available'])
        self.assertFalse(resp.data['model_ready'])
