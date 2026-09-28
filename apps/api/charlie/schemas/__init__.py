"""Pydantic request and response models. JSON uses camelCase; Python uses snake_case."""

from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, field_validator
from pydantic.alias_generators import to_camel


class ApiModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, from_attributes=True)

    @field_validator("*", mode="after")
    @classmethod
    def _utc(cls, value: Any) -> Any:
        """Every timestamp leaves the API in UTC with its zone. SQLite (tests,
        local runs) hands back naive datetimes; a browser would read those as
        local time and show "6 hrs ago" for something just done."""
        if isinstance(value, datetime) and value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value
