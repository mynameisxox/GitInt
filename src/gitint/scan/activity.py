"""When someone commits: a week of hours (Monday first), in the author's own
local time, read from each commit's date and its UTC offset."""
from __future__ import annotations

from datetime import datetime


def empty() -> list[list[int]]:
    return [[0] * 24 for _ in range(7)]


def add(grid: list[list[int]], iso: str) -> bool:
    """Count one commit at `iso` (an ISO date with its offset); False if unreadable."""
    try:
        d = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        return False
    grid[d.weekday()][d.hour] += 1
    return True


def total(grid: list[list[int]]) -> int:
    return sum(map(sum, grid))
