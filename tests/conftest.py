"""Test-wide settings.

Exam and meeting APIs require a signed-in account in every deployment. The
API tests call them without a login, so the check is switched off here; a
dedicated test switches it back on to prove the guard works.
"""

import os

os.environ.setdefault("EXAM_AUTH_REQUIRED", "0")
