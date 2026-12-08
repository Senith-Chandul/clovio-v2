"""Voice and typed commands. Plain `def`: speech-to-text and the AI block, so FastAPI runs this in its thread pool."""

import random
import uuid

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.orm import Session

from app.core.access import membership
from app.core.db import get_db
from app.core.security import get_current_user
from app.models import EventSource, Task, User
from app.schemas import AssistOut
from app.services import assist
from app.services.llm import transcribe

router = APIRouter(prefix="/api", tags=["assist"])

MAX_AUDIO = 10 * 1024 * 1024  # a voice command is seconds long; this is far more than enough


def _history(raw: str | None) -> list[assist.Turn]:
    if not raw:
        return []
    try:
        return TypeAdapter(list[assist.Turn]).validate_json(raw)[-assist.MAX_TURNS:]
    except ValidationError:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The conversation history couldn't be read.")


@router.post("/assist", response_model=AssistOut, response_model_exclude_unset=True)
def assist_command(
    text: str | None = Form(None, max_length=2000),
    audio: UploadFile | None = File(None),
    project_id: uuid.UUID | None = Form(None),
    task_id: uuid.UUID | None = Form(None),
    history: str | None = Form(None, max_length=8000),
    confirm: str | None = Form(None, max_length=8000),
    pending: str | None = Form(None, max_length=8000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Say or type what changed. Without `project_id` it works across all your projects; `task_id` is the task
    on screen; `history` is the conversation so far (JSON: [{"role": "you" | "clovio", "text": ...}]).

    A bigger change comes back as a `proposal`. Send its token as `confirm` to make it, or keep talking with it as
    `pending`: a "yes" makes it, a "no" drops it, and anything else is a new command. The audio is transcribed and
    dropped, never stored."""
    if confirm:
        return assist.confirm(db, user, confirm, text or "Yes", EventSource.app)
    if project_id:
        membership(db, project_id, user)
    if task_id:
        task = db.get(Task, task_id)
        if task is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found.")
        membership(db, task.project_id, user)
    source = EventSource.app
    if audio is not None:
        data = audio.file.read(MAX_AUDIO + 1)
        if len(data) > MAX_AUDIO:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "That recording is too long. Keep voice commands short.")
        if not data:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The recording was empty. Try again.")
        hint = assist.hint(db, user, project_id)
        db.commit()  # release the connection while the audio is transcribed
        text = transcribe(data, audio.filename or "voice.webm", hint)
        if not text:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "I didn't catch anything. Try again a little closer to the mic.")
        source = EventSource.voice
    if not text or not text.strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Say or type what changed.")
    if pending and assist.is_yes(text):
        return assist.confirm(db, user, pending, text, source)
    if pending and assist.is_no(text):
        return AssistOut(transcript=text, reply=random.choice(assist.DECLINED), answered=True, applied=[], choices=[])
    return assist.run(db, user, text, source, project_id, task_id, _history(history))
