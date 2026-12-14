"""Identity (Neon): who people are, what role they have, their preferences."""

import enum
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Enum, String
from sqlalchemy.orm import Mapped, mapped_column

from charlie.models.base import IdentityBase, Timestamped


class Role(enum.StrEnum):
    admin = "admin"
    analyst = "analyst"
    customer = "customer"


class Theme(enum.StrEnum):
    light = "light"
    dark = "dark"


class User(Timestamped, IdentityBase):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(120), unique=True)
    display_name: Mapped[str] = mapped_column(String(200))
    email: Mapped[str | None] = mapped_column(String(320), unique=True)
    # The IdP's stable `sub`; linked on first SSO sign-in by matching email.
    idp_subject: Mapped[str | None] = mapped_column(String(255), unique=True)
    role: Mapped[Role] = mapped_column(Enum(Role, name="user_role"))
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    # Clerk's id for the invitation that brought this person in (inv_...), so
    # it can be withdrawn when the account goes and so the Users page can tell
    # "asked, not yet arrived" from "signed in". Null for anybody who was
    # never invited: the seeded accounts, and SSO or dev sign-ins.
    invite_id: Mapped[str | None] = mapped_column(String(255))
    invited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # None follows the operating system's preference.
    theme: Mapped[Theme | None] = mapped_column(Enum(Theme, name="theme"))
