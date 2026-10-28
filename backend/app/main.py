import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pymongo.errors import ConnectionFailure, OperationFailure, PyMongoError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import get_settings
from app.db import close_client, ensure_indexes, get_db
from app.errors import AppError
from app.routers import admin_settings, attendance, auth, dashboard, employees, me, reports, users
from app.services.face import engine_status, start_warm_up

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("attendance")

# Applied to the web app when the backend serves it (production single-origin mode).
CONTENT_SECURITY_POLICY = (
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; "
    "style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; "
    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()  # fails fast on unsafe configuration
    settings.upload_dir.mkdir(parents=True, exist_ok=True)
    try:
        get_db().command("ping")
        ensure_indexes()
        logger.info("Connected to MongoDB database '%s' and ensured indexes.", settings.mongo_db_name)
    except OperationFailure as exc:
        logger.error(
            "MongoDB index creation failed (%s). Run scripts/init_db.py for details.",
            (exc.details or {}).get("codeName", exc.code),
        )
    except PyMongoError:
        # Do not log the URI: it may contain credentials. Indexes are created on the
        # first request after MongoDB becomes reachable.
        logger.error("Could not connect to MongoDB. Check MONGO_URI and that MongoDB is running.")
    if settings.face_warmup:
        start_warm_up()
    yield
    close_client()


def _mount_frontend(app: FastAPI, dist: Path) -> None:
    index = dist / "index.html"
    if not index.is_file():
        raise RuntimeError(f"SERVE_FRONTEND_DIR is set but {index} does not exist. Run 'npm run build' first.")
    if (dist / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        if path == "api" or path.startswith("api/"):
            raise AppError(404, "NOT_FOUND", "Not found.")
        candidate = (dist / path).resolve()
        if path and candidate.is_file() and candidate.is_relative_to(dist):
            return FileResponse(candidate)
        # Client-side routes (/employees/123 etc.) all load the app shell.
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="Field Worker Attendance API", version="2.0.0", lifespan=lifespan)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        # Credentials: the refresh cookie, when the web app is hosted on another origin
        # listed in CORS_ORIGINS. Origins are always explicit ('*' is refused at startup).
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Requested-With"],
        expose_headers=["Content-Disposition"],
    )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Permissions-Policy"] = "camera=(self), microphone=(), geolocation=()"
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        if not request.url.path.startswith("/api/") and settings.serve_frontend_dir:
            response.headers["Content-Security-Policy"] = CONTENT_SECURITY_POLICY
        return response

    @app.exception_handler(AppError)
    async def app_error_handler(_request: Request, exc: AppError):
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.message, "code": exc.code, **exc.extra},
        )

    @app.exception_handler(RequestValidationError)
    async def validation_handler(_request: Request, exc: RequestValidationError):
        errors = []
        for err in exc.errors():
            field = ".".join(str(p) for p in err.get("loc", []) if p not in ("body", "query", "path"))
            message = str(err.get("msg", "Invalid value")).removeprefix("Value error, ")
            errors.append({"field": field, "message": message})
        first = errors[0]["message"] if errors else "Invalid request."
        return JSONResponse(
            status_code=422,
            content={"detail": first, "code": "VALIDATION_ERROR", "errors": errors},
        )

    @app.exception_handler(StarletteHTTPException)
    async def http_error_handler(_request: Request, exc: StarletteHTTPException):
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": str(exc.detail), "code": "HTTP_ERROR"},
        )

    # ConnectionFailure covers server selection timeouts, dropped connections and
    # network timeouts. The message never includes the URI.
    @app.exception_handler(ConnectionFailure)
    async def db_unavailable_handler(_request: Request, exc: ConnectionFailure):
        logger.error("Database unavailable while handling a request (%s).", type(exc).__name__)
        return JSONResponse(
            status_code=503,
            content={"detail": "The database is unavailable. Please try again shortly.", "code": "DB_UNAVAILABLE"},
        )

    @app.exception_handler(Exception)
    async def unhandled_handler(_request: Request, exc: Exception):
        logger.exception("Unhandled error: %s", type(exc).__name__)
        return JSONResponse(
            status_code=500,
            content={"detail": "An unexpected error occurred.", "code": "INTERNAL_ERROR"},
        )

    @app.get("/api/health", tags=["health"])
    def health() -> dict:
        try:
            get_db().command("ping")
            database = "ok"
        except PyMongoError:
            database = "unavailable"
        return {"status": "ok", "database": database, "face_engine": engine_status()}

    @app.get("/api/meta", tags=["health"])
    def meta() -> dict:
        # Non-sensitive display settings the frontend needs before sign-in.
        return {
            "timezone": settings.app_timezone,
            "max_upload_mb": settings.max_upload_mb,
            "anti_spoofing": settings.face_anti_spoofing,
        }

    for module in (auth, users, employees, attendance, me, dashboard, reports, admin_settings):
        app.include_router(module.router, prefix="/api")

    if settings.serve_frontend_dir is not None:
        _mount_frontend(app, settings.serve_frontend_dir)

    return app


app = create_app()
