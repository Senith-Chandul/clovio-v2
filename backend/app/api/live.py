import asyncio

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials

from app.core.config import settings
from app.core.db import SessionLocal
from app.core.security import _bearer, user_for_token
from app.services import live

router = APIRouter(prefix="/api", tags=["live"])

PING_SECONDS = 20  # keeps proxies from closing a quiet stream, and notices a browser that has gone
# A stream ends after this and the web app reconnects at once, which re-checks the sign-in and replaces a connection
# that has silently died somewhere along the way.
MAX_SECONDS = 15 * 60


def _signed_in(credentials: HTTPAuthorizationCredentials | None):
    # Its own short session: get_current_user's would stay open, holding a database connection, as long as the stream.
    with SessionLocal() as db:
        return user_for_token(db, credentials).id


@router.get("/live", response_class=StreamingResponse)
async def live_events(request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(_bearer)):
    """Server-sent events for the signed-in person: `{"t": "project" | "chat", "id": …}` or `{"t": "notifications"}`,
    each meaning "reload this". 404 when live updates are off, so the web app keeps polling."""
    if not settings.LIVE_UPDATES:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Live updates are off on this server.")
    user_id = await run_in_threadpool(_signed_in, credentials)

    async def stream():
        queue = live.subscribe(user_id)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + MAX_SECONDS
        try:
            yield ": connected\n\n"
            while loop.time() < deadline:
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=PING_SECONDS)
                    yield f"data: {item}\n\n"
                except TimeoutError:
                    if await request.is_disconnected():
                        break
                    yield ": ping\n\n"
        finally:
            live.unsubscribe(user_id, queue)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
