from flask import Blueprint, jsonify, request
from services.sql.sql_service import SqlService

sql_bp = Blueprint("sql_bp", __name__)


@sql_bp.route("/api/sql/run", methods=["POST"])
def run_sql():
    body = request.get_json(silent=True) or {}
    query = body.get("query", "")
    try:
        limit = max(1, min(int(body.get("limit", 500)), 1000))   # result rows per run
    except (TypeError, ValueError):
        limit = 500
    tables = body.get("tables")
    from api.routes.job_routes import rate_limited, run_job
    limited = rate_limited("workspace.query")
    if limited:
        return limited
    return run_job("playground_sql", {"query": query, "limit": limit, "tables": tables}, meta={"language": "sql"})


@sql_bp.route("/api/sql/tables", methods=["GET"])
def sql_tables():
    return jsonify({"status": "ok", "tables": SqlService.list_tables()})
