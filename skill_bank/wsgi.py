"""
WSGI config for skill_bank project.

It exposes the WSGI callable as a module-level variable named ``application``.
"""

import logging
import os
from pathlib import Path
import django
from django.core.wsgi import get_wsgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'skill_bank.settings')

logger = logging.getLogger(__name__)


def _ensure_runtime_setup():
    """
    Auto-apply migrations and collectstatic on WSGI boot when the host
    runs gunicorn directly without executing build.sh.
    """
    try:
        from django.conf import settings
        from django.core.management import call_command
        from django.db import connection

        existing_tables = set(connection.introspection.table_names())
        if 'django_session' not in existing_tables or 'skills' not in existing_tables:
            logger.warning("Missing core DB tables on boot; running migrate --noinput...")
            call_command('migrate', '--noinput', verbosity=1)

        from django.contrib.auth.models import User
        if not User.objects.filter(username='demouser').exists():
            logger.warning("Demo users missing on boot; seeding demo accounts...")
            from create_demo_users import setup_demo_accounts
            setup_demo_accounts()

        static_root = Path(settings.STATIC_ROOT)
        if not settings.DEBUG and not static_root.exists():
            logger.warning("STATIC_ROOT missing on boot; running collectstatic --noinput...")
            static_root.mkdir(parents=True, exist_ok=True)
            call_command('collectstatic', '--noinput', verbosity=0)
    except Exception as exc:
        logger.error("Auto runtime setup failed: %s", exc)


django.setup()
_ensure_runtime_setup()
application = get_wsgi_application()
