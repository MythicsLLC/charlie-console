from typing import Literal

from pydantic import Field

from charlie.models import Role, Theme
from charlie.schemas import ApiModel


class Me(ApiModel):
    id: int
    username: str
    display_name: str
    role: Role
    theme: Theme | None
    csrf_token: str


class Preferences(ApiModel):
    theme: Theme | None


class DevUser(ApiModel):
    username: str
    display_name: str
    role: Role


class AuthConfig(ApiModel):
    mode: Literal["dev", "oidc"]
    # Only filled in dev mode: the seeded accounts the login page offers.
    dev_users: list[DevUser] = Field(default_factory=list)


class DevLogin(ApiModel):
    username: str
