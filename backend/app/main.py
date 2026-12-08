import logging

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import assist, auth, calendars, chat, dashboard, live, notifications, plan, projects, tasks
from app.core.config import settings
from app.core.db import SessionLocal
from app.services import live as live_updates

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

app = FastAPI(title="Clovio API", version="2.0.0")
log = logging.getLogger("clovio")


# Added before CORS, so it sits inside it: a crash still gets CORS headers, and the browser shows this message
# instead of "can't reach the server".
@app.middleware("http")
async def errors_as_json(request: Request, call_next):
    try:
        return await call_next(request)
    except Exception:
        log.exception("Unhandled error on %s %s", request.method, request.url.path)
        return JSONResponse({"detail": "Something went wrong on the server. Try again in a moment."}, status_code=500)


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    # Local development on any port (Vite moves to the next free one).
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health", tags=["health"])
def health():
    return {"ok": True}


for module in (auth, projects, tasks, plan, assist, notifications, calendars, chat, live, dashboard):
    app.include_router(module.router)

if settings.LIVE_UPDATES:
    live_updates.install(SessionLocal)
