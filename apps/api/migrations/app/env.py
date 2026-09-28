"""Alembic environment for the 'app' database. Logic lives in charlie.migrate."""

from charlie.migrate import run_environment

run_environment("app")
