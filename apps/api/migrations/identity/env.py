"""Alembic environment for the 'identity' database. Logic lives in charlie.migrate."""

from charlie.migrate import run_environment

run_environment("identity")
