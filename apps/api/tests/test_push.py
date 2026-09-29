"""Phase 4.3: pushing a .dat to the pod — settings, the HDL calls, the engine."""

from charlie.config import Settings
from charlie.models import Upload, UploadStatus


def test_pushing_is_off_unless_turned_on() -> None:
    settings = Settings(env="test")
    assert settings.hdl_push_enabled is False
    assert settings.hdl_push_to_production is False


def test_upload_statuses_read_as_the_console_shows_them() -> None:
    assert Upload.__table__.c.status.default.arg is UploadStatus.queued  # type: ignore[attr-defined]
    assert [s.value for s in UploadStatus] == [
        "Queued",
        "In progress",
        "Succeeded",
        "Completed with errors",
        "Failed",
        "Cancelled",
    ]
