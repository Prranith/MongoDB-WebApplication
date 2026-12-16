"""Test-wide settings.

Exam and meeting APIs require a signed-in account in every deployment. The
API tests call them without a login, so the check is switched off here; a
dedicated test switches it back on to prove the guard works.
"""

import os

os.environ.setdefault("EXAM_AUTH_REQUIRED", "0")
# Most API tests fire many runs in a row; rate limits have their own tests
# (tests/test_rate_limits.py) that switch them back on.
os.environ.setdefault("RATE_LIMITS", "0")
