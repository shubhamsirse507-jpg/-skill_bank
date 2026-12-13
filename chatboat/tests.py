"""Tests for chatboat Skye Local bridge and toggleable topic guard."""

from __future__ import annotations

import json
from unittest.mock import patch

from django.contrib.auth.models import AnonymousUser
from django.template.loader import render_to_string
from django.test import RequestFactory, TestCase, override_settings

from chatboat.ai_service import generate_ai_response, is_skill_related
from chatboat.views import chat as chat_view


class ChatboatSkyeTests(TestCase):
    def test_topic_guard_keywords_include_coding_and_cybersecurity(self) -> None:
        self.assertTrue(is_skill_related("Write a C# binary search function"))
        self.assertTrue(is_skill_related("Teach defensive cybersecurity basics"))

    @override_settings(SKYE_TOPIC_GUARD_ENABLED=False)
    @patch('chatboat.ai_service.call_pollinations_ai', return_value='ok-reply')
    @patch('chatboat.ai_service.call_duckduckgo_ai', side_effect=RuntimeError('skip'))
    def test_topic_guard_disabled_allows_general_prompts(self, _ddg, _poll) -> None:
        res = generate_ai_response("random non keyword question", requested_provider="duckduckgo")
        self.assertNotEqual(res["provider_used"], "Skye Topic Guard")
        self.assertEqual(res["response"], "ok-reply")

    @override_settings(SKYE_TOPIC_GUARD_ENABLED=True)
    def test_topic_guard_enabled_blocks_unrelated_prompt(self) -> None:
        res = generate_ai_response("tell me a random joke about weather", requested_provider="gemini")
        self.assertEqual(res["provider_used"], "Skye Topic Guard")

    @patch('chatboat.ai_service.call_pollinations_ai')
    @patch('chatboat.ai_service.call_duckduckgo_ai')
    @patch('api.skillgpt_client.ask_skillgpt')
    def test_skye_local_never_falls_back_to_internet(self, mock_ask, mock_ddg, mock_poll) -> None:
        mock_ask.return_value = {
            "available": False,
            "model_ready": False,
            "output": "offline",
        }
        res = generate_ai_response("Write Python binary search", requested_provider="skye_local")
        self.assertEqual(res["provider_used"], "Skye Local (Offline)")
        mock_ddg.assert_not_called()
        mock_poll.assert_not_called()

    @patch('api.skillgpt_client.ask_skillgpt')
    def test_chat_api_send_forwards_skye_local(self, mock_ask) -> None:
        mock_ask.return_value = {
            "available": True,
            "model_ready": True,
            "task": "teach_concept",
            "skill": "Python",
            "output": "def hello(): pass",
        }
        resp = self.client.post(
            '/chat/api/send/',
            data=json.dumps({
                "message": "Write Python hello",
                "provider": "skye_local",
                "task": "teach_concept",
                "skill": "Python",
            }),
            content_type='application/json',
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["provider_used"], "Skye (Local 127.0.0.1)")
        self.assertEqual(body["response"], "def hello(): pass")
        mock_ask.assert_called_once_with(task="teach_concept", skill="Python", user_input="Write Python hello")

    def test_chat_page_includes_skye_local_and_coaching_controls(self) -> None:
        req = RequestFactory().get('/chat/')
        req.user = AnonymousUser()
        resp = chat_view(req)
        self.assertEqual(resp.status_code, 200)
        html = resp.content.decode('utf-8')
        self.assertIn('value="skye_local"', html)
        self.assertIn('id="coachTaskSelector"', html)
        self.assertIn('id="coachSkillInput"', html)

    def test_ai_widget_partial_includes_skye_local_controls(self) -> None:
        html = render_to_string('partials/ai_widget.html')
        self.assertIn('id="svAiProvider"', html)
        self.assertIn('value="skye_local"', html)
        self.assertIn('id="svAiTask"', html)
        self.assertIn('id="svAiSkill"', html)
