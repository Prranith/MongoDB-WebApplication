"""
api/index.py
Flask-based Vercel serverless API bootstrap.
Zero PySide6 dependency. Registers modular blueprints.
"""

import os
import time
import secrets
import sys
from pathlib import Path

# Add project root so all core/ and utils/ imports work
ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(ROOT))

from flask import Flask, request, g, jsonify, session
from flask_cors import CORS

from utils.logger import setup_logging, get_logger, set_correlation_id

# Initialize logging early; enable JSON logs in production-like environments
# (Previously sys.getenv, which does not exist, so JSON logs could never be enabled.)
_setup_json_logs = os.getenv("JSON_LOGS", "0").strip().lower() in ("1", "true", "yes")

setup_logging(level="INFO", json_logs=_setup_json_logs)

log = get_logger(__name__)

# Initialize Flask app
app = Flask(__name__)
_is_production = bool(os.getenv("VERCEL")) or os.getenv("APP_ENV", "").strip().lower() == "production"
_cookie_secure = os.getenv("COOKIE_SECURE", "1" if _is_production else "0").strip().lower() not in {"0", "false", "no"}
app.config.update(
    SECRET_KEY=os.getenv("AUTH_SECRET_KEY", "").strip() or secrets.token_hex(32),
    SESSION_COOKIE_NAME="codeleaf_session",
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SECURE=_cookie_secure,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_PATH="/",
    SESSION_COOKIE_DOMAIN=None,
    SESSION_COOKIE_MAX_AGE=int(os.getenv("AUTH_SESSION_TTL_DAYS", "14")) * 24 * 60 * 60,
    SESSION_REFRESH_EACH_REQUEST=True,
    PERMANENT_SESSION_LIFETIME=__import__("datetime").timedelta(days=int(os.getenv("AUTH_SESSION_TTL_DAYS", "14"))),
)
_cors_origins = [origin.strip() for origin in os.getenv("CORS_ORIGINS", "").split(",") if origin.strip()]
if _cors_origins:
    CORS(app, supports_credentials=True, origins=_cors_origins)
else:
    CORS(app, supports_credentials=True)

# Prepare the built-in code runtimes (CPython/Clang WebAssembly) in a
# background thread so the first run on a fresh instance is fast.
if "pytest" not in sys.modules:
    try:
        from services.compiler import sandbox as _sandbox

        _sandbox.prewarm()
    except Exception as _prewarm_error:  # runtimes then warm up on first use
        log.warning("sandbox_prewarm_failed", error=str(_prewarm_error))

# Import blueprints from the modular routes folder
from api.routes.static_routes import static_bp
from api.routes.database_routes import database_bp
from api.routes.file_routes import file_bp
from api.routes.analytics_routes import analytics_bp
from api.routes.exam_routes import exam_bp
from api.routes.meeting_routes import meeting_bp
from api.routes.sandbox_health_routes import sandbox_health_bp
from api.routes.sql_routes import sql_bp
from api.routes.ai_routes import ai_bp
from api.routes.auth_routes import auth_bp
from api.routes.admin_routes import admin_bp
from api.routes.job_routes import jobs_bp

# Register blueprints to keep code structure modular and maintainable
app.register_blueprint(static_bp)
app.register_blueprint(database_bp)
app.register_blueprint(file_bp)
app.register_blueprint(analytics_bp)
app.register_blueprint(exam_bp)
app.register_blueprint(meeting_bp)
app.register_blueprint(sandbox_health_bp)
app.register_blueprint(sql_bp)
app.register_blueprint(ai_bp)
app.register_blueprint(auth_bp)
app.register_blueprint(admin_bp)
app.register_blueprint(jobs_bp)


@app.before_request
def _before_request():
    """Inject a correlation id into the request context for observability."""
    correlation_id = request.headers.get("X-Correlation-ID")
    request_id = request.headers.get("X-Request-ID")
    set_correlation_id(correlation_id, request_id=request_id)
    g.correlation_id = correlation_id or set_correlation_id()
    g.request_started = time.perf_counter()

    # Authentication is opt-in until provider credentials and AUTH_REQUIRED=1
    # are configured in the deployment environment. Analytics and auth routes
    # remain public so the home screen and sign-in flow can load.
    from services.auth.auth_service import AUTH_REQUIRED, current_user
    g.user = current_user()
    # Exams and meetings always need a signed-in account, whatever
    # AUTH_REQUIRED says: the account is what ties a seat, a score or a host
    # to a person. (EXAM_AUTH_REQUIRED=0 only for automated tests.)
    # Three exam URLs carry their own proof instead of a sign-in: QStash's
    # wake-up call (signed JWT), the results-email archive link (HMAC) and the
    # grading-queue drain call (shared secret).
    signed_exam_path = request.path in ("/api/exam/timer", "/api/exam/grading/drain") or (
        request.path.startswith("/api/exam/room/") and request.path.endswith("/archive/download"))
    if (request.path.startswith("/api/exam/") or request.path.startswith("/api/meeting/")) and not g.user and not signed_exam_path             and os.getenv("EXAM_AUTH_REQUIRED", "1").strip().lower() not in {"0", "false", "no"}:
        return jsonify({"error": "Sign in to continue", "code": "AUTH_REQUIRED"}), 401
    if AUTH_REQUIRED and request.path.startswith("/api/"):
        # The administrator login is a separate public entry point. Every
        # other admin API remains protected by its own server-side session
        # decorator in admin_routes.py.
        # Admin APIs authenticate through the separate administrator session
        # enforced by admin_routes._require_admin. Do not let the ordinary
        # student session guard reject those requests before that decorator
        # gets a chance to validate the admin identity.
        public_readonly_practice = (
            request.path == "/api/collections"
            or request.path == "/api/schema"
            or request.path.startswith("/api/schema/")
            or request.path.startswith("/api/sample/")
            or request.path == "/api/snippets"
        )
        public = (
            request.path.startswith("/api/auth/")
            or request.path.startswith("/api/admin/")
            or request.path.startswith("/api/analytics")
            # Constant probe programs only; see sandbox_health_routes.py.
            or request.path == "/api/sandbox/health"
            or public_readonly_practice
            or signed_exam_path
        )
        is_admin_api = request.path.startswith("/api/admin/")
        # Admin APIs have their own independent session and role guard. Do
        # not let the ordinary student session gate intercept them first.
        if not public and not is_admin_api and not g.user:
            return jsonify({"error": "Authentication required", "code": "AUTH_REQUIRED"}), 401

    # Retried writes with the same Idempotency-Key are answered once.
    from services.shared import idempotency_middleware
    return idempotency_middleware.before()


@app.after_request
def _after_request(response):
    from services.shared import idempotency_middleware
    response = idempotency_middleware.after(response)
    """Propagate correlation ids and log completed requests in structured form."""
    if g.get("correlation_id"):
        response.headers["X-Correlation-ID"] = g.correlation_id
    started = g.get("request_started")
    if started is not None:
        from services.shared import request_metrics
        request_metrics.record(request, response, (time.perf_counter() - started) * 1000, g.get("user"))
    log.info(
        "request_completed",
        method=request.method,
        path=request.path,
        status=response.status_code,
        correlation_id=g.get("correlation_id"),
    )
    return response


# Vercel calls this 'app' variable via handler
handler = app
